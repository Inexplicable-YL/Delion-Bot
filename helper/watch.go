package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/sse"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
)

const (
	watchMaxPaths    = 4096
	watchMaxIDLength = 128

	watchReadBuffer = 64 << 10

	watchWaitMs = 200

	watchKeepAlive = 30 * time.Second
)

const watchMask = syscall.IN_CREATE | syscall.IN_DELETE | syscall.IN_MOVED_FROM |
	syscall.IN_MOVED_TO | syscall.IN_DELETE_SELF | syscall.IN_MOVE_SELF

func isStructural(mask uint32) bool { return mask&watchMask != 0 }

type inotifyEvent struct {
	wd   int32
	mask uint32
}

func splitInotifyEvents(buffer []byte) []inotifyEvent {
	events := make([]inotifyEvent, 0, len(buffer)/syscall.SizeofInotifyEvent)
	for len(buffer) >= syscall.SizeofInotifyEvent {
		size := syscall.SizeofInotifyEvent + int(binary.NativeEndian.Uint32(buffer[12:16]))
		if size > len(buffer) {
			break
		}
		events = append(events, inotifyEvent{
			wd:   int32(binary.NativeEndian.Uint32(buffer[0:4])),
			mask: binary.NativeEndian.Uint32(buffer[4:8]),
		})
		buffer = buffer[size:]
	}
	return events
}

type watchHub struct {
	logger *log.Logger
	fanout *watchFanout

	stop     chan struct{}
	stopOnce sync.Once

	mu      sync.Mutex
	stopped bool
	fd      int
	epfd    int
	byWD    map[int32]*watchedDir
	byPath  map[string]*watchedDir
	sets    map[string]map[string]bool
	batch   watchBatch
}

type watchedDir struct {
	wd   int32
	path string
	ids  map[string]bool
}

func newWatchHub(logger *log.Logger) *watchHub {
	return &watchHub{
		logger: logger,
		fanout: newWatchFanout(logger),
		stop:   make(chan struct{}),
		fd:     -1,
		epfd:   -1,
		byWD:   map[int32]*watchedDir{},
		byPath: map[string]*watchedDir{},
		sets:   map[string]map[string]bool{},
		batch:  newWatchBatch(),
	}
}

func (h *watchHub) set(id string, paths []string) (int, []string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.stopped {
		return 0, nil, errors.New("helper 正在退出")
	}
	if err := h.ensureLocked(); err != nil {
		return 0, nil, err
	}
	wanted := make(map[string]bool, len(paths))
	skipped := make([]string, 0)
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			skipped = append(skipped, path)
			continue
		}
		wanted[path] = true
	}
	current := h.sets[id]
	if current == nil {
		current = map[string]bool{}
		h.sets[id] = current
	}

	for path := range current {
		if !wanted[path] {
			h.releaseLocked(id, path)
		}
	}
	watching := 0
	for path := range wanted {
		if current[path] {
			watching++
			continue
		}
		if err := h.attachLocked(id, path); err != nil {
			h.logger.Printf("监视 %s 失败：%v", path, err)
			skipped = append(skipped, path)
			continue
		}
		watching++
	}
	sort.Strings(skipped)
	return watching, skipped, nil
}

func (h *watchHub) forgetID(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for path := range h.sets[id] {
		h.releaseLocked(id, path)
	}
	delete(h.sets, id)
	delete(h.batch.pending, id)
}

func (h *watchHub) attachLocked(id, path string) error {
	if dir := h.byPath[path]; dir != nil {
		dir.ids[id] = true
		h.sets[id][path] = true
		return nil
	}

	wd, err := syscall.InotifyAddWatch(h.fd, path, watchMask|syscall.IN_ONLYDIR)
	if err != nil {
		return err
	}
	dir := &watchedDir{wd: int32(wd), path: path, ids: map[string]bool{id: true}}
	h.byWD[dir.wd] = dir
	h.byPath[dir.path] = dir
	h.sets[id][path] = true
	return nil
}

func (h *watchHub) releaseLocked(id, path string) {
	dir := h.byPath[path]
	if dir == nil {
		return
	}
	delete(dir.ids, id)
	if set := h.sets[id]; set != nil {
		delete(set, path)
	}
	if len(dir.ids) == 0 {
		h.forgetLocked(dir)
	}
}

func (h *watchHub) forgetLocked(dir *watchedDir) {
	h.dropLocked(dir)
	if h.fd < 0 {
		return
	}

	if _, err := syscall.InotifyRmWatch(h.fd, uint32(dir.wd)); err != nil && !errors.Is(err, syscall.EINVAL) {
		h.logger.Printf("摘除 watch %s 失败：%v", dir.path, err)
	}
}

func (h *watchHub) dropLocked(dir *watchedDir) {
	delete(h.byWD, dir.wd)
	delete(h.byPath, dir.path)
}

func (h *watchHub) ensureLocked() error {
	if h.fd >= 0 {
		return nil
	}
	fd, err := syscall.InotifyInit1(syscall.IN_CLOEXEC | syscall.IN_NONBLOCK)
	if err != nil {
		return fmt.Errorf("inotify 不可用：%w", err)
	}
	epfd, err := syscall.EpollCreate1(syscall.EPOLL_CLOEXEC)
	if err != nil {
		syscall.Close(fd)
		return fmt.Errorf("epoll 不可用：%w", err)
	}
	if err := syscall.EpollCtl(epfd, syscall.EPOLL_CTL_ADD, fd, &syscall.EpollEvent{
		Events: syscall.EPOLLIN,
		Fd:     int32(fd),
	}); err != nil {
		syscall.Close(epfd)
		syscall.Close(fd)
		return fmt.Errorf("监听 inotify 失败：%w", err)
	}
	h.fd, h.epfd = fd, epfd
	go h.mergeLoop()
	go h.inotifyLoop(fd, epfd)
	return nil
}

func (h *watchHub) close() {
	h.stopOnce.Do(func() {
		h.mu.Lock()
		h.stopped = true
		h.mu.Unlock()
		close(h.stop)
	})
}

func (h *watchHub) inotifyLoop(fd, epfd int) {
	buffer := make([]byte, watchReadBuffer)
	ready := make([]syscall.EpollEvent, 8)
	for {
		select {
		case <-h.stop:
			h.closeFDs(fd, epfd)
			return
		default:
		}
		count, err := syscall.EpollWait(epfd, ready, watchWaitMs)
		if err != nil {
			if errors.Is(err, syscall.EINTR) {
				continue
			}
			h.closeFDs(fd, epfd)
			return
		}
		if count <= 0 {
			continue
		}
		h.drain(fd, buffer)
	}
}

func (h *watchHub) drain(fd int, buffer []byte) {
	for {
		count, err := syscall.Read(fd, buffer)
		if count > 0 {
			for _, event := range splitInotifyEvents(buffer[:count]) {
				h.handleEvent(event)
			}
		}
		switch {
		case errors.Is(err, syscall.EAGAIN):
			return
		case errors.Is(err, syscall.EINTR):
			continue
		case err != nil:
			h.logger.Printf("读 inotify 失败：%v", err)
			return
		case count == 0:
			return
		}
	}
}

func (h *watchHub) closeFDs(fd, epfd int) {
	h.mu.Lock()
	if h.fd == fd {
		h.fd, h.epfd = -1, -1
	}
	h.mu.Unlock()
	syscall.Close(epfd)
	syscall.Close(fd)
}

func (h *watchHub) handleEvent(event inotifyEvent) {
	if event.wd < 0 || event.mask&syscall.IN_Q_OVERFLOW != 0 {
		h.mu.Lock()
		h.batch.overflow()
		h.mu.Unlock()
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	dir := h.byWD[event.wd]
	if dir == nil {
		return
	}
	if isStructural(event.mask) {
		for id := range dir.ids {
			h.batch.note(id, dir.path)
		}
	}
	if event.mask&syscall.IN_IGNORED != 0 {

		for id := range dir.ids {
			delete(h.sets[id], dir.path)
		}
		h.dropLocked(dir)
	}
}

func (h *watchHub) mergeLoop() {
	ticker := time.NewTicker(watchMergeWindow)
	defer ticker.Stop()
	for {
		select {
		case <-h.stop:
			return
		case <-ticker.C:
			h.mu.Lock()
			events := h.batch.take()
			h.mu.Unlock()
			h.fanout.publish(events)
		}
	}
}

func (s *server) handleWatch(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		s.watchSet(w, r)
	case http.MethodDelete:
		s.watchForget(w, r)
	case http.MethodGet:
		s.watchStream(w, r)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "只支持 POST/DELETE/GET")
	}
}

func (s *server) watchSet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string   `json:"id"`
		Paths []string `json:"paths"`
	}
	if !api.DecodeBody(w, r, &req) {
		return
	}
	id := strings.TrimSpace(req.ID)
	if len(id) == 0 || len(id) > watchMaxIDLength {
		writeError(w, http.StatusBadRequest, "bad_request",
			fmt.Sprintf("id 长度需要在 1 到 %d 之间", watchMaxIDLength))
		return
	}
	if len(req.Paths) > watchMaxPaths {
		writeError(w, http.StatusBadRequest, "bad_request", fmt.Sprintf("一次最多 %d 个路径", watchMaxPaths))
		return
	}
	paths := make([]string, 0, len(req.Paths))
	for _, raw := range req.Paths {
		path, err := api.RequireAbsPath(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		paths = append(paths, path)
	}
	watching, skipped, err := s.watch.set(id, paths)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "watch_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"watching": watching, "skipped": skipped})
}

func (s *server) watchForget(w http.ResponseWriter, r *http.Request) {
	s.watch.forgetID(strings.TrimSpace(r.URL.Query().Get("id")))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *server) watchStream(w http.ResponseWriter, r *http.Request) {

	sub := s.watch.fanout.subscribe()
	defer s.watch.fanout.unsubscribe(sub)

	stream := sse.Open(w)
	if stream == nil {
		return
	}

	stream.Flush()

	keepAlive := time.NewTicker(watchKeepAlive)
	defer keepAlive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-keepAlive.C:
			stream.Comment("keep-alive")
			if stream.Failed() {
				return
			}
		case event := <-sub.ch:
			stream.Send(event)
			if stream.Failed() {
				return
			}
		}
	}
}
