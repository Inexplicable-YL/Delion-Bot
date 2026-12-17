package scope

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
)

const maxSearchFileBytes = 200_000

type Match struct {
	Path    string      `json:"path"`
	Line    int         `json:"line"`
	Text    string      `json:"text"`
	Context []MatchLine `json:"context,omitempty"`
}

type MatchLine struct {
	Line int    `json:"line"`
	Text string `json:"text"`
}

func searchLimit(input Request) int {
	if input.Limit <= 0 {
		return 200
	}
	return int(min(input.Limit, 200))
}

func grepFile(ctx context.Context, root *os.Root, name string, input Request) Response {
	if input.Pattern == "" || len(input.Pattern) > 512 {
		return Response{Error: "The search pattern must be 1 to 512 bytes."}
	}
	expression, err := regexp.Compile(input.Pattern)
	if err != nil {
		return Response{Error: "Invalid search pattern."}
	}
	if input.Glob != "" {
		if match, err := path.Match(input.Glob, name); err != nil || !match {
			return Response{}
		}
	}
	if info, err := root.Lstat(name); err == nil && info.Size() > maxSearchFileBytes {
		return Response{Limited: true, SkippedFiles: 1}
	}
	data, err := readFile(root, name, maxSearchFileBytes)
	if err != nil {
		return Response{Error: "Unable to read the file or the file exceeds the size limit."}
	}
	if ctx.Err() != nil {
		return Response{Error: "Operation cancelled."}
	}
	var reply Response
	seen := 0
	appendMatches(&reply, expression, input.Path, data, input, &seen)
	return reply
}

func appendMatches(reply *Response, expression *regexp.Regexp, name string, data []byte, input Request, seen *int) {
	if bytes.ContainsRune(data, '\x00') {
		return
	}
	lines := bytes.Split(data, []byte{'\n'})
	contextLines := max(0, min(input.Context, 20))
	for index, line := range lines {
		if !expression.Match(line) {
			continue
		}
		*seen++
		if *seen <= input.Offset {
			continue
		}
		if len(reply.Matches) >= searchLimit(input) {
			reply.Limited = true
			reply.NextOffset = int64(input.Offset + len(reply.Matches))
			return
		}
		match := Match{
			Path: name,
			Line: index + 1,
			Text: string(line[:min(len(line), 512)]),
		}
		if contextLines > 0 {
			for other := max(0, index-contextLines); other < min(len(lines), index+contextLines+1); other++ {
				if other != index {
					text := lines[other]
					match.Context = append(match.Context, MatchLine{Line: other + 1, Text: string(text[:min(len(text), 512)])})
				}
			}
		}
		reply.Matches = append(reply.Matches, match)
	}
}

func search(ctx context.Context, root *os.Root, input Request) Response {
	if input.Pattern == "" || len(input.Pattern) > 512 {
		return Response{Error: "The search pattern must be 1 to 512 bytes."}
	}
	var expression *regexp.Regexp
	var err error
	if input.Action == "grep" {
		expression, err = regexp.Compile(input.Pattern)
	} else {
		_, err = path.Match(input.Pattern, "")
	}
	if err != nil {
		return Response{Error: "Invalid search pattern."}
	}
	if input.Glob != "" {
		if _, err := path.Match(input.Glob, ""); err != nil {
			return Response{Error: "Invalid file filter pattern."}
		}
	}
	var reply Response
	visited, remaining, seen := 0, 8*1024*1024, 0
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if visited >= 10_000 || remaining <= 0 {
			reply.Limited = true
			return fs.SkipAll
		}
		visited++
		if err != nil {
			reply.Limited = true
			if entry != nil && entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if name == "." {
			return nil
		}
		depth := strings.Count(name, "/") + 1
		visible := path.Join(input.Path, name)
		if excludedPath(visible, input.ExcludedPaths) || internalName(entry.Name()) || (root.Name() == "/" && depth == 1 && systemDirectoryName(entry.Name())) ||
			(input.SkipHidden && strings.HasPrefix(entry.Name(), ".")) ||
			(input.MaxDepth != nil && depth > *input.MaxDepth) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.IsDir() && !entry.Type().IsRegular() {
			return nil
		}
		if expression == nil {
			candidate := entry.Name()
			if strings.Contains(input.Pattern, "/") {
				candidate = name
			}
			if match, _ := path.Match(input.Pattern, candidate); match && (!input.FilesOnly || !entry.IsDir()) {
				seen++
				if seen <= input.Offset {
					return nil
				}
				if len(reply.Entries) >= searchLimit(input) {
					reply.Limited = true
					reply.NextOffset = int64(input.Offset + len(reply.Entries))
					return fs.SkipAll
				}
				reply.Entries = append(reply.Entries, visible)
			}
			return nil
		}
		if entry.IsDir() {
			return nil
		}
		if input.Glob != "" {
			if match, _ := path.Match(input.Glob, entry.Name()); !match {
				return nil
			}
		}
		info, err := entry.Info()
		if err != nil || info.Size() > maxSearchFileBytes || info.Size() > int64(remaining) {
			reply.SkippedFiles++
			return nil
		}
		remaining -= int(info.Size())
		data, err := readFile(root, name, max(1, info.Size()))
		if err != nil {
			reply.SkippedFiles++
			return nil
		}
		appendMatches(&reply, expression, visible, data, input, &seen)
		if reply.Limited {
			return fs.SkipAll
		}
		return nil
	})
	if err != nil && !errors.Is(err, fs.SkipAll) {
		return Response{Error: "The search did not complete."}
	}
	reply.Limited = reply.Limited || reply.SkippedFiles > 0
	return reply
}
