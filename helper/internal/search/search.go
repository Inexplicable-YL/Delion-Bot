package search

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
)

const (
	globMaxLimit   = 5000
	searchMaxLimit = 1000
	searchMaxCtx   = 20

	searchLineLimit = 500

	searchFileLimit = 16 << 20
	searchTimeout   = 60 * time.Second
)

var skippedDirs = map[string]bool{".git": true, "node_modules": true}

var BundledRg string

func rgPath() string {
	for _, name := range []string{BundledRg, "rg"} {
		if name == "" {
			continue
		}
		if found, err := exec.LookPath(name); err == nil {
			return found
		}
	}
	return ""
}

func globPattern(pattern string) string {
	pattern = strings.TrimPrefix(strings.TrimSpace(pattern), "/")
	if !strings.Contains(pattern, "/") {
		return "**/" + pattern
	}
	return pattern
}

func matchGlob(pattern, name string) bool {
	return matchSegments(strings.Split(pattern, "/"), strings.Split(name, "/"))
}

func matchSegments(pattern, name []string) bool {
	for len(pattern) > 0 {
		if pattern[0] == "**" {
			rest := pattern[1:]
			for i := 0; i <= len(name); i++ {
				if matchSegments(rest, name[i:]) {
					return true
				}
			}
			return false
		}
		if len(name) == 0 {
			return false
		}
		if ok, err := path.Match(pattern[0], name[0]); err != nil || !ok {
			return false
		}
		pattern, name = pattern[1:], name[1:]
	}
	return len(name) == 0
}

type globResult struct {
	Files     []string `json:"files"`
	Truncated bool     `json:"truncated"`
	Backend   string   `json:"backend"`
}

func HandleGlob(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path    string `json:"path"`
		Pattern string `json:"pattern"`
		Limit   int    `json:"limit"`
	}
	if !api.DecodeBody(w, r, &req) {
		return
	}
	root, ok := searchRoot(w, req.Path)
	if !ok {
		return
	}
	if strings.TrimSpace(req.Pattern) == "" {
		api.Error(w, http.StatusBadRequest, "bad_request", "pattern 不能为空")
		return
	}
	limit := clamp(req.Limit, 1, globMaxLimit, 1000)
	ctx, cancel := context.WithTimeout(r.Context(), searchTimeout)
	defer cancel()
	result, err := globFiles(ctx, root, globPattern(req.Pattern), limit)
	if err != nil {
		api.Error(w, http.StatusInternalServerError, "glob_failed", err.Error())
		return
	}
	api.JSON(w, http.StatusOK, result)
}

func globFiles(ctx context.Context, root, pattern string, limit int) (globResult, error) {
	if rg := rgPath(); rg != "" {
		files, truncated, err := rgFiles(ctx, rg, root, pattern, limit)
		if err == nil {
			return globResult{Files: files, Truncated: truncated, Backend: "rg"}, nil
		}
	}
	files := []string{}
	truncated := false
	err := walkFiles(ctx, root, func(rel string, _ fs.DirEntry) bool {
		if !matchGlob(pattern, rel) {
			return true
		}
		if len(files) >= limit {
			truncated = true
			return false
		}
		files = append(files, rel)
		return true
	})
	return globResult{Files: files, Truncated: truncated, Backend: "walk"}, err
}

func rgFiles(ctx context.Context, rg, root, pattern string, limit int) ([]string, bool, error) {
	cmd := exec.CommandContext(ctx, rg, "--files", "--hidden", "--no-messages",
		"-g", pattern, "-g", "!.git", "-g", "!node_modules")
	cmd.Dir = root
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, false, err
	}
	if err := cmd.Start(); err != nil {
		return nil, false, err
	}
	files := []string{}
	truncated := false
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	for scanner.Scan() {
		if len(files) >= limit {
			truncated = true
			break
		}
		files = append(files, filepath.ToSlash(strings.TrimPrefix(scanner.Text(), "./")))
	}
	_ = cmd.Process.Kill()
	waitErr := cmd.Wait()

	if len(files) == 0 && waitErr != nil && exitCodeOf(waitErr) > 1 {
		return nil, false, waitErr
	}
	return files, truncated, nil
}

func walkFiles(ctx context.Context, root string, visit func(rel string, entry fs.DirEntry) bool) error {
	stop := errors.New("stop")
	err := filepath.WalkDir(root, func(full string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if entry.IsDir() {
			if full != root && skippedDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(root, full)
		if err != nil {
			return nil
		}
		if !visit(filepath.ToSlash(rel), entry) {
			return stop
		}
		return nil
	})
	if errors.Is(err, stop) {
		return nil
	}
	return err
}

type searchMatch struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`

	Context []searchLine `json:"context,omitempty"`
}

type searchLine struct {
	Line int    `json:"line"`
	Text string `json:"text"`
}

type searchResult struct {
	Matches   []searchMatch `json:"matches"`
	Truncated bool          `json:"truncated"`
	Backend   string        `json:"backend"`
}

type searchRequest struct {
	Path       string `json:"path"`
	Pattern    string `json:"pattern"`
	Glob       string `json:"glob"`
	IgnoreCase bool   `json:"ignoreCase"`
	Literal    bool   `json:"literal"`
	Context    int    `json:"context"`
	Limit      int    `json:"limit"`
}

func HandleSearch(w http.ResponseWriter, r *http.Request) {
	var req searchRequest
	if !api.DecodeBody(w, r, &req) {
		return
	}
	root, ok := searchRoot(w, req.Path)
	if !ok {
		return
	}
	if req.Pattern == "" {
		api.Error(w, http.StatusBadRequest, "bad_request", "pattern 不能为空")
		return
	}
	req.Limit = clamp(req.Limit, 1, searchMaxLimit, 100)
	req.Context = clamp(req.Context, 0, searchMaxCtx, 0)
	ctx, cancel := context.WithTimeout(r.Context(), searchTimeout)
	defer cancel()
	result, err := searchFiles(ctx, root, req)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "search_failed", err.Error())
		return
	}
	api.JSON(w, http.StatusOK, result)
}

func searchFiles(ctx context.Context, root string, req searchRequest) (searchResult, error) {
	if rg := rgPath(); rg != "" {
		return rgSearch(ctx, rg, root, req)
	}
	return walkSearch(ctx, root, req)
}

func rgSearch(ctx context.Context, rg, root string, req searchRequest) (searchResult, error) {
	args := []string{"--json", "--hidden", "--no-messages", "-g", "!.git", "-g", "!node_modules"}
	if req.IgnoreCase {
		args = append(args, "--ignore-case")
	}
	if req.Literal {
		args = append(args, "--fixed-strings")
	}
	if req.Context > 0 {
		args = append(args, "--context", fmt.Sprint(req.Context))
	}
	if glob := strings.TrimPrefix(req.Glob, "**/"); glob != "" {
		args = append(args, "-g", glob)
	}
	args = append(args, "-e", req.Pattern, ".")
	cmd := exec.CommandContext(ctx, rg, args...)
	cmd.Dir = root
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return searchResult{}, err
	}
	if err := cmd.Start(); err != nil {
		return searchResult{}, err
	}
	result := searchResult{Matches: []searchMatch{}, Backend: "rg"}
	collector := newContextCollector(req.Context)
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 64<<10), 64<<20)
	for scanner.Scan() {
		var event struct {
			Type string `json:"type"`
			Data struct {
				Path       struct{ Text string } `json:"path"`
				Lines      struct{ Text string } `json:"lines"`
				LineNumber int                   `json:"line_number"`
			} `json:"data"`
		}
		if json.Unmarshal(scanner.Bytes(), &event) != nil {
			continue
		}
		file := filepath.ToSlash(strings.TrimPrefix(event.Data.Path.Text, "./"))
		text := trimLine(event.Data.Lines.Text)
		switch event.Type {
		case "begin":
			collector.reset()
		case "context":
			collector.context(&result, file, event.Data.LineNumber, text)
		case "match":
			if len(result.Matches) >= req.Limit {
				result.Truncated = true
				break
			}
			collector.match(&result, file, event.Data.LineNumber, text)
		}
		if result.Truncated {
			break
		}
	}
	_ = cmd.Process.Kill()
	waitErr := cmd.Wait()

	if !result.Truncated && waitErr != nil && exitCodeOf(waitErr) == 2 && len(result.Matches) == 0 {
		message := strings.TrimSpace(stderr.String())
		if message == "" {
			message = waitErr.Error()
		}
		return searchResult{}, errors.New(message)
	}
	return result, nil
}

type contextCollector struct {
	size        int
	pending     []searchLine
	pendingFile string
	file        string
	last        *searchMatch
	after       int
}

func newContextCollector(size int) *contextCollector { return &contextCollector{size: size} }

func (c *contextCollector) reset() {
	c.pending, c.pendingFile, c.file, c.last, c.after = nil, "", "", nil, 0
}

func (c *contextCollector) context(result *searchResult, file string, line int, text string) {
	if c.size == 0 {
		return
	}
	if c.last != nil && c.file == file && c.after < c.size {
		c.last.Context = append(c.last.Context, searchLine{Line: line, Text: text})
		c.after++
		return
	}
	if c.pendingFile != file {
		c.pending, c.pendingFile = nil, file
	}
	c.pending = append(c.pending, searchLine{Line: line, Text: text})
	if len(c.pending) > c.size {
		c.pending = c.pending[len(c.pending)-c.size:]
	}
}

func (c *contextCollector) match(result *searchResult, file string, line int, text string) {
	match := searchMatch{Path: file, Line: line, Text: text}
	if c.pendingFile == file {
		match.Context = append(match.Context, c.pending...)
	}
	c.pending = nil
	result.Matches = append(result.Matches, match)
	c.file = file
	c.last = &result.Matches[len(result.Matches)-1]
	c.after = 0
}

func walkSearch(ctx context.Context, root string, req searchRequest) (searchResult, error) {
	source := req.Pattern
	if req.Literal {
		source = regexp.QuoteMeta(source)
	}
	if req.IgnoreCase {
		source = "(?i)" + source
	}
	pattern, err := regexp.Compile(source)
	if err != nil {
		return searchResult{}, fmt.Errorf("正则无效（远端没有 rg，按 Go RE2 语法解析）：%v", err)
	}
	glob := strings.TrimPrefix(req.Glob, "**/")
	result := searchResult{Matches: []searchMatch{}, Backend: "walk"}
	err = walkFiles(ctx, root, func(rel string, entry fs.DirEntry) bool {
		if glob != "" && !matchGlob(globPattern(glob), rel) {
			return true
		}
		if info, err := entry.Info(); err != nil || info.Size() > searchFileLimit {
			return true
		}
		return searchFile(filepath.Join(root, rel), rel, pattern, req, &result)
	})
	return result, err
}

func searchFile(full, rel string, pattern *regexp.Regexp, req searchRequest, result *searchResult) bool {
	body, err := os.ReadFile(full)
	if err != nil || bytes.IndexByte(body[:min(len(body), 8000)], 0) >= 0 {
		return true
	}
	lines := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
	collector := newContextCollector(req.Context)
	lastEmitted := 0
	for index, line := range lines {
		if !pattern.MatchString(line) {
			continue
		}
		if len(result.Matches) >= req.Limit {
			result.Truncated = true
			return false
		}
		number := index + 1

		for before := max(number-req.Context, lastEmitted+1); before < number; before++ {
			collector.context(result, rel, before, trimLine(lines[before-1]))
		}
		collector.match(result, rel, number, trimLine(line))
		lastEmitted = number
		for after := number + 1; after <= min(number+req.Context, len(lines)); after++ {
			if pattern.MatchString(lines[after-1]) {
				break
			}
			collector.context(result, rel, after, trimLine(lines[after-1]))
			lastEmitted = after
		}
	}
	return true
}

func trimLine(text string) string {
	text = strings.TrimRight(text, "\r\n")
	if len(text) > searchLineLimit {

		cut := searchLineLimit
		for cut > 0 && !utf8RuneStart(text[cut]) {
			cut--
		}
		return text[:cut] + "…"
	}
	return text
}

func utf8RuneStart(b byte) bool { return b&0xC0 != 0x80 }

func searchRoot(w http.ResponseWriter, raw string) (string, bool) {
	root, err := api.RequireAbsPath(raw)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_path", err.Error())
		return "", false
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		api.Error(w, http.StatusNotFound, "not_found", fmt.Sprintf("Path not found: %s", root))
		return "", false
	}
	return root, true
}

func clamp(value, low, high, fallback int) int {
	if value == 0 {
		return fallback
	}
	return max(low, min(value, high))
}

func exitCodeOf(err error) int {
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode()
	}
	return -1
}
