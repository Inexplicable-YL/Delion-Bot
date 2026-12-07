package watch

import (
	"log"
	"sort"
	"sync"
	"time"
)

const (
	watchMergeWindow = 200 * time.Millisecond

	watchMaxChangePaths = 256

	watchSubscriberQueue = 256
)

const (
	watchReasonOverflow = "overflow"
	watchReasonTooMany  = "too-many-changes"
	watchReasonSlowSub  = "subscriber-slow"
)

type watchEvent struct {
	Type   string   `json:"type"`
	ID     string   `json:"id"`
	Paths  []string `json:"paths,omitempty"`
	Reason string   `json:"reason,omitempty"`
}

type watchBatch struct {
	pending map[string]*watchPending
	global  string
}

type watchPending struct {
	paths map[string]bool
	reset string
}

func newWatchBatch() watchBatch {
	return watchBatch{pending: map[string]*watchPending{}}
}

func (b *watchBatch) note(id, path string) {
	p := b.pending[id]
	if p == nil {
		p = &watchPending{paths: map[string]bool{}}
		b.pending[id] = p
	}
	if p.reset != "" || p.paths[path] {
		return
	}
	p.paths[path] = true
}

func (b *watchBatch) overflow() {
	b.pending = map[string]*watchPending{}
	b.global = watchReasonOverflow
}

func (b *watchBatch) take() []watchEvent {
	pending := b.pending
	b.pending = map[string]*watchPending{}
	events := make([]watchEvent, 0, len(pending)+1)
	if b.global != "" {
		events = append(events, watchEvent{Type: "reset", ID: "*", Reason: b.global})
		b.global = ""
	}
	ids := make([]string, 0, len(pending))
	for id := range pending {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		event, ok := pending[id].event(id)
		if ok {
			events = append(events, event)
		}
	}
	return events
}

func (p *watchPending) event(id string) (watchEvent, bool) {
	if p.reset != "" {
		return watchEvent{Type: "reset", ID: id, Reason: p.reset}, true
	}
	if len(p.paths) == 0 {
		return watchEvent{}, false
	}
	if len(p.paths) > watchMaxChangePaths {
		return watchEvent{Type: "reset", ID: id, Reason: watchReasonTooMany}, true
	}
	paths := make([]string, 0, len(p.paths))
	for path := range p.paths {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return watchEvent{Type: "change", ID: id, Paths: paths}, true
}

type watchFanout struct {
	logger *log.Logger

	mu   sync.Mutex
	subs map[*watchSubscriber]bool
}

type watchSubscriber struct {
	ch chan watchEvent
}

func newWatchFanout(logger *log.Logger) *watchFanout {
	return &watchFanout{logger: logger, subs: map[*watchSubscriber]bool{}}
}

func (f *watchFanout) subscribe() *watchSubscriber {
	sub := &watchSubscriber{ch: make(chan watchEvent, watchSubscriberQueue)}
	f.mu.Lock()
	f.subs[sub] = true
	f.mu.Unlock()
	return sub
}

func (f *watchFanout) unsubscribe(sub *watchSubscriber) {
	f.mu.Lock()
	delete(f.subs, sub)
	f.mu.Unlock()
}

func (f *watchFanout) publish(events []watchEvent) {
	if len(events) == 0 {
		return
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	for sub := range f.subs {
		for _, event := range events {
			f.send(sub, event)
		}
	}
}

func (f *watchFanout) send(sub *watchSubscriber, event watchEvent) {
	select {
	case sub.ch <- event:
		return
	default:
	}

	dropped := 0
drain:
	for {
		select {
		case <-sub.ch:
			dropped++
		default:
			break drain
		}
	}
	f.logger.Printf("订阅者落后，丢弃 %d 条事件并改发 reset", dropped)
	select {
	case sub.ch <- watchEvent{Type: "reset", ID: "*", Reason: watchReasonSlowSub}:
	default:
	}
	select {
	case sub.ch <- event:
	default:
	}
}
