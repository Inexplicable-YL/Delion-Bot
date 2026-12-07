package sse

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
)

type Writer struct {
	mu      sync.Mutex
	w       http.ResponseWriter
	flusher http.Flusher
	broken  bool
}

func (s *Writer) Send(value any) {
	body, err := json.Marshal(value)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken {
		return
	}
	if _, err := fmt.Fprintf(s.w, "data: %s\n\n", body); err != nil {
		s.broken = true
		return
	}
	s.flusher.Flush()
}

func (s *Writer) Flush() {
	s.flusher.Flush()
}

func (s *Writer) Failed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.broken
}

func (s *Writer) Comment(text string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken {
		return
	}
	if _, err := fmt.Fprintf(s.w, ": %s\n\n", text); err != nil {
		s.broken = true
		return
	}
	s.flusher.Flush()
}

func Open(w http.ResponseWriter) *Writer {
	flusher, ok := w.(http.Flusher)
	if !ok {
		api.Error(w, http.StatusInternalServerError, "no_stream", "当前连接不支持流式响应")
		return nil
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	return &Writer{w: w, flusher: flusher}
}
