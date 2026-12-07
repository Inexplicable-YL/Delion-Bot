package tasks

import (
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
	"github.com/Inexplicable-YL/delion-bot/helper/internal/sandbox"
	"github.com/Inexplicable-YL/delion-bot/helper/internal/sse"
)

const (
	taskBufferBytes = 8 << 20

	taskRetention    = 100
	taskRetentionAge = time.Hour
	taskMaxIDLength  = 128
	killGracePeriod  = 5 * time.Second

	taskAttachGrace = 30 * time.Second
	pumpBufferSize  = 32 * 1024

	taskKeepAlive = 30 * time.Second
)

type taskState string

const (
	stateRunning   taskState = "running"
	stateExited    taskState = "exited"
	stateCancelled taskState = "cancelled"
	stateTimeout   taskState = "timeout"
)

type outputRing struct {
	data  []byte
	start int
	size  int
	total int64
}

func newOutputRing(capacity int) *outputRing {
	return &outputRing{data: make([]byte, capacity)}
}

func (r *outputRing) write(chunk []byte) {
	capacity := len(r.data)
	r.total += int64(len(chunk))
	if len(chunk) >= capacity {
		copy(r.data, chunk[len(chunk)-capacity:])
		r.start, r.size = 0, capacity
		return
	}
	end := (r.start + r.size) % capacity
	first := copy(r.data[end:], chunk)
	copy(r.data, chunk[first:])
	r.size += len(chunk)
	if r.size > capacity {
		r.start = (r.start + r.size - capacity) % capacity
		r.size = capacity
	}
}

func (r *outputRing) readFrom(offset int64) (chunk []byte, next int64, gap int64) {
	oldest := r.total - int64(r.size)
	if offset < oldest {
		gap = oldest - offset
		offset = oldest
	}
	if offset >= r.total {
		return nil, r.total, gap
	}
	skip := int(offset - oldest)
	length := r.size - skip
	chunk = make([]byte, length)
	capacity := len(r.data)
	from := (r.start + skip) % capacity
	first := copy(chunk, r.data[from:min(from+length, capacity)])
	copy(chunk[first:], r.data[:length-first])
	return chunk, r.total, gap
}

type task struct {
	id      string
	command string
	cwd     string
	pid     int
	started time.Time

	mu       sync.Mutex
	state    taskState
	exitCode int
	signal   string
	finished time.Time
	output   *outputRing

	changed chan struct{}
	done    chan struct{}

	readers map[*int64]struct{}

	awaiting *int64

	drained chan struct{}
}

type taskView struct {
	ID         string `json:"id"`
	Command    string `json:"command"`
	Cwd        string `json:"cwd"`
	PID        int    `json:"pid"`
	State      string `json:"state"`
	ExitCode   int    `json:"exitCode"`
	Signal     string `json:"signal,omitempty"`
	StartedAt  int64  `json:"startedAt"`
	DurationMs int64  `json:"durationMs"`

	Output int64 `json:"output"`
}

func (t *task) snapshotLocked() taskView {
	end := time.Now()
	if !t.finished.IsZero() {
		end = t.finished
	}
	return taskView{
		ID:         t.id,
		Command:    t.command,
		Cwd:        t.cwd,
		PID:        t.pid,
		State:      string(t.state),
		ExitCode:   t.exitCode,
		Signal:     t.signal,
		StartedAt:  t.started.UnixMilli(),
		DurationMs: end.Sub(t.started).Milliseconds(),
		Output:     t.output.total,
	}
}

func (t *task) snapshot() taskView {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snapshotLocked()
}

func (t *task) notifyLocked() {
	close(t.changed)
	t.changed = make(chan struct{})
}

func (t *task) append(chunk []byte) {
	t.mu.Lock()
	for t.behindLocked(int64(len(chunk))) {
		drained := t.drained
		t.mu.Unlock()
		<-drained
		t.mu.Lock()
	}
	t.output.write(chunk)
	t.notifyLocked()
	t.mu.Unlock()
}

func (t *task) behindLocked(incoming int64) bool {
	limit := int64(len(t.output.data))
	for offset := range t.readers {
		if t.output.total+incoming-*offset > limit {
			return true
		}
	}
	return false
}

func (t *task) releaseAwaitingLocked() {
	if t.awaiting == nil {
		return
	}
	delete(t.readers, t.awaiting)
	t.awaiting = nil
	t.drainedLocked()
}

func (t *task) drainedLocked() {
	close(t.drained)
	t.drained = make(chan struct{})
}

func (t *task) finish(code int, signal string) {
	t.mu.Lock()
	if t.state == stateRunning {
		t.state = stateExited
	}
	t.exitCode = code
	t.signal = signal
	t.finished = time.Now()
	t.notifyLocked()
	t.mu.Unlock()
	close(t.done)
}

func (t *task) running() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.state == stateRunning
}

func (t *task) cancel(state taskState) {
	t.mu.Lock()
	if t.state != stateRunning {
		t.mu.Unlock()
		return
	}
	t.state = state
	t.releaseAwaitingLocked()
	t.mu.Unlock()
	killGroup(t.pid, syscall.SIGTERM)
	go func() {
		select {
		case <-t.done:
		case <-time.After(killGracePeriod):
			killGroup(t.pid, syscall.SIGKILL)
		}
	}()
}

func killGroup(pgid int, signal syscall.Signal) {
	if pgid <= 0 {
		return
	}
	_ = syscall.Kill(-pgid, signal)
}

type taskRequest struct {
	ID        string          `json:"id"`
	Command   string          `json:"command"`
	Cwd       string          `json:"cwd"`
	TimeoutMs int             `json:"timeoutMs"`
	Env       []string        `json:"env"`
	Sandbox   *sandboxRequest `json:"sandbox,omitempty"`
}

type sandboxRequest struct {
	Mode  string   `json:"mode"`
	Roots []string `json:"roots"`
}

type Manager struct {
	logger   *log.Logger
	mu       sync.Mutex
	tasks    map[string]*task
	order    []string
	stopping bool
}

func New(logger *log.Logger) *Manager {
	return &Manager{logger: logger, tasks: map[string]*task{}}
}

func (m *Manager) startTask(req taskRequest) (*task, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, ok := m.tasks[req.ID]; ok {
		return existing, false, nil
	}
	if m.stopping {
		return nil, false, errors.New("helper 正在退出")
	}

	argv := []string{"bash", "-lc", req.Command}
	if req.Sandbox != nil {
		confined, err := sandbox.Command(req.Command, req.Sandbox.Mode, req.Cwd, req.Sandbox.Roots)
		if err != nil {
			return nil, false, err
		}
		argv = confined
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = req.Cwd
	if len(req.Env) > 0 {
		cmd.Env = append(os.Environ(), req.Env...)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, false, err
	}
	cmd.Stdout = writer
	cmd.Stderr = writer
	if err := cmd.Start(); err != nil {
		reader.Close()
		writer.Close()
		return nil, false, err
	}
	writer.Close()

	awaiting := int64(0)
	t := &task{
		id:       req.ID,
		command:  req.Command,
		cwd:      req.Cwd,
		pid:      cmd.Process.Pid,
		started:  time.Now(),
		state:    stateRunning,
		output:   newOutputRing(taskBufferBytes),
		changed:  make(chan struct{}),
		done:     make(chan struct{}),
		readers:  map[*int64]struct{}{&awaiting: {}},
		awaiting: &awaiting,
		drained:  make(chan struct{}),
	}
	m.tasks[t.id] = t
	m.order = append(m.order, t.id)
	m.pruneTasksLocked()

	go func() {
		t.pump(reader)
		reader.Close()
		code, signal := exitStatus(cmd.Wait())
		t.finish(code, signal)
	}()
	time.AfterFunc(taskAttachGrace, func() {
		t.mu.Lock()
		t.releaseAwaitingLocked()
		t.mu.Unlock()
	})
	if req.TimeoutMs > 0 {
		timeout := time.Duration(req.TimeoutMs) * time.Millisecond
		go func() {
			select {
			case <-t.done:
			case <-time.After(timeout):
				t.cancel(stateTimeout)
			}
		}()
	}
	return t, true, nil
}

func (m *Manager) pruneTasksLocked() {
	cutoff := time.Now().Add(-taskRetentionAge)
	kept := make([]string, 0, len(m.order))
	settled := 0
	for i := len(m.order) - 1; i >= 0; i-- {
		t := m.tasks[m.order[i]]
		t.mu.Lock()
		ended, finished := t.state != stateRunning, t.finished
		t.mu.Unlock()
		if ended {
			settled++
			if settled > taskRetention || finished.Before(cutoff) {
				delete(m.tasks, t.id)
				continue
			}
		}
		kept = append(kept, t.id)
	}

	for i, j := 0, len(kept)-1; i < j; i, j = i+1, j-1 {
		kept[i], kept[j] = kept[j], kept[i]
	}
	m.order = kept
}

func (m *Manager) taskByID(id string) *task {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.tasks[id]
}

func (m *Manager) Stop(reason string) {
	m.mu.Lock()
	m.stopping = true
	tasks := make([]*task, 0, len(m.tasks))
	for _, t := range m.tasks {
		tasks = append(tasks, t)
	}
	m.mu.Unlock()
	for _, t := range tasks {
		if !t.running() {
			continue
		}
		m.logger.Printf("终止任务 %s（%s）", t.id, reason)
		t.cancel(stateCancelled)
	}
}

func (t *task) pump(reader io.Reader) {
	buffer := make([]byte, pumpBufferSize)
	for {
		count, err := reader.Read(buffer)
		if count > 0 {
			t.append(buffer[:count])
		}
		if err != nil {
			return
		}
	}
}

func exitStatus(err error) (int, string) {
	if err == nil {
		return 0, ""
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if status, ok := exitErr.Sys().(syscall.WaitStatus); ok {
			if status.Signaled() {
				return 128 + int(status.Signal()), status.Signal().String()
			}
			return status.ExitStatus(), ""
		}
		return exitErr.ExitCode(), ""
	}
	return 1, ""
}

func (m *Manager) Handle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		m.mu.Lock()
		views := make([]taskView, 0, len(m.order))
		for _, id := range m.order {
			views = append(views, m.tasks[id].snapshot())
		}
		m.mu.Unlock()
		sort.SliceStable(views, func(i, j int) bool { return views[i].StartedAt < views[j].StartedAt })
		api.JSON(w, http.StatusOK, map[string]any{"tasks": views})
	case http.MethodPost:
		m.createTask(w, r)
	default:
		api.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "只支持 GET/POST")
	}
}

func (m *Manager) createTask(w http.ResponseWriter, r *http.Request) {
	var req taskRequest
	if !api.DecodeBody(w, r, &req) {
		return
	}
	req.ID = strings.TrimSpace(req.ID)
	if req.ID == "" || len(req.ID) > taskMaxIDLength || strings.ContainsAny(req.ID, "/?#") {
		api.Error(w, http.StatusBadRequest, "bad_request",
			fmt.Sprintf("id 长度需要在 1 到 %d 之间，且不含 / ? #", taskMaxIDLength))
		return
	}
	if strings.TrimSpace(req.Command) == "" {
		api.Error(w, http.StatusBadRequest, "bad_request", "command 不能为空")
		return
	}
	if strings.TrimSpace(req.Cwd) != "" {
		path, err := api.RequireAbsPath(req.Cwd)
		if err != nil {
			api.Error(w, http.StatusBadRequest, "bad_cwd", err.Error())
			return
		}
		if info, err := os.Stat(path); err != nil || !info.IsDir() {
			api.Error(w, http.StatusBadRequest, "bad_cwd", fmt.Sprintf("工作目录不可用：%s", path))
			return
		}
		req.Cwd = path
	}
	t, created, err := m.startTask(req)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "start_failed", err.Error())
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"task": t.snapshot(), "created": created})
}

func (m *Manager) HandleAction(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/v1/tasks/")
	id, action, _ := strings.Cut(rest, "/")
	t := m.taskByID(id)
	if t == nil {
		api.Error(w, http.StatusNotFound, "not_found", "任务不存在或已过期")
		return
	}
	switch {
	case action == "" && r.Method == http.MethodGet:
		api.JSON(w, http.StatusOK, map[string]any{"task": t.snapshot()})
	case action == "stream" && r.Method == http.MethodGet:
		offset, err := api.QueryInt(r, "offset", 0)
		if err != nil {
			api.Error(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		t.stream(w, r, offset)
	case action == "cancel" && r.Method == http.MethodPost:
		t.cancel(stateCancelled)
		api.JSON(w, http.StatusOK, map[string]any{"task": t.snapshot()})
	default:
		api.Error(w, http.StatusNotFound, "not_found", "未知的任务子路径")
	}
}

func (t *task) stream(w http.ResponseWriter, r *http.Request, offset int64) {
	stream := sse.Open(w)
	if stream == nil {
		return
	}

	stream.Flush()
	keepAlive := time.NewTicker(taskKeepAlive)
	defer keepAlive.Stop()

	sent := offset
	t.mu.Lock()
	t.readers[&sent] = struct{}{}
	t.releaseAwaitingLocked()
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		delete(t.readers, &sent)
		t.drainedLocked()
		t.mu.Unlock()
	}()
	for {
		t.mu.Lock()
		chunk, next, gap := t.output.readFrom(offset)
		ended := t.state != stateRunning && !t.finished.IsZero()
		view := t.snapshotLocked()
		changed := t.changed
		t.mu.Unlock()

		if gap > 0 {
			stream.Send(map[string]any{"type": "gap", "offset": offset, "bytes": gap})
			offset += gap
		}
		if len(chunk) > 0 {
			stream.Send(map[string]any{"type": "output", "offset": offset, "data": chunk})
		}
		offset = next
		t.mu.Lock()
		sent = offset
		t.drainedLocked()
		t.mu.Unlock()
		if ended {
			stream.Send(map[string]any{
				"type":       "exit",
				"state":      view.State,
				"code":       view.ExitCode,
				"signal":     view.Signal,
				"durationMs": view.DurationMs,
				"output":     view.Output,
			})
			return
		}
		if stream.Failed() {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-changed:
		case <-keepAlive.C:
			stream.Comment("keep-alive")
		}
	}
}
