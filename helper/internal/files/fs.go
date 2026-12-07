package files

import (
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"syscall"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
)

const (
	statBatchLimit = 512
	accessRead     = 4
)

type dirEntry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Directory  bool   `json:"directory"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"`
}

type statEntry struct {
	Path      string `json:"path"`
	Exists    bool   `json:"exists"`
	Directory bool   `json:"directory"`

	Readable   bool  `json:"readable"`
	Size       int64 `json:"size"`
	ModifiedAt int64 `json:"modifiedAt"`
}

func HandleList(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path   string `json:"path"`
		Locate bool   `json:"locate"`
	}
	if !api.DecodeBody(w, r, &req) {
		return
	}
	path, err := api.RequireAbsPath(req.Path)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_path", err.Error())
		return
	}
	if req.Locate {
		info, err := os.Stat(path)
		if err != nil {
			api.JSON(w, http.StatusOK, map[string]any{"path": path, "kind": "missing"})
			return
		}
		if !info.IsDir() {
			api.JSON(w, http.StatusOK, map[string]any{"path": path, "kind": "file"})
			return
		}
	}
	entries, err := listEntries(path)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "list_failed", err.Error())
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"path": path, "kind": "directory", "entries": entries})
}

func listEntries(path string) ([]dirEntry, error) {
	items, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	entries := make([]dirEntry, 0, len(items))
	for _, item := range items {
		info, err := item.Info()
		if err != nil {
			continue
		}
		entries = append(entries, dirEntry{
			Name:       info.Name(),
			Path:       filepath.Join(path, info.Name()),
			Directory:  info.IsDir(),
			Size:       info.Size(),
			ModifiedAt: info.ModTime().UnixMilli(),
		})
	}
	return entries, nil
}

func HandleStat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Paths []string `json:"paths"`
	}
	if !api.DecodeBody(w, r, &req) {
		return
	}
	if len(req.Paths) == 0 {
		api.Error(w, http.StatusBadRequest, "bad_request", "paths 不能为空")
		return
	}
	if len(req.Paths) > statBatchLimit {
		api.Error(w, http.StatusBadRequest, "bad_request", fmt.Sprintf("一次最多 %d 个路径", statBatchLimit))
		return
	}
	items := make([]statEntry, 0, len(req.Paths))
	for _, raw := range req.Paths {
		path, err := api.RequireAbsPath(raw)
		if err != nil {
			items = append(items, statEntry{Path: raw})
			continue
		}
		info, err := os.Lstat(path)
		if err != nil {
			items = append(items, statEntry{Path: path})
			continue
		}
		items = append(items, statEntry{
			Path:       path,
			Exists:     true,
			Directory:  info.IsDir(),
			Readable:   syscall.Access(path, accessRead) == nil,
			Size:       info.Size(),
			ModifiedAt: info.ModTime().UnixMilli(),
		})
	}
	api.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func HandleRead(w http.ResponseWriter, r *http.Request, logger *log.Logger) {
	path, err := api.RequireAbsPath(r.URL.Query().Get("path"))
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_path", err.Error())
		return
	}
	offset, err := api.QueryInt(r, "offset", 0)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	length, err := api.QueryInt(r, "length", 0)
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	file, err := os.Open(path)
	if err != nil {
		api.Error(w, http.StatusNotFound, "open_failed", err.Error())
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		api.Error(w, http.StatusInternalServerError, "stat_failed", err.Error())
		return
	}
	if info.IsDir() {
		api.Error(w, http.StatusBadRequest, "is_directory", "目录不能按文件读取")
		return
	}
	if offset > info.Size() {
		api.Error(w, http.StatusRequestedRangeNotSatisfiable, "bad_range",
			fmt.Sprintf("offset 超出文件大小（%d > %d）", offset, info.Size()))
		return
	}
	if offset > 0 {
		if _, err := file.Seek(offset, io.SeekStart); err != nil {
			api.Error(w, http.StatusInternalServerError, "seek_failed", err.Error())
			return
		}
	}
	remaining := info.Size() - offset
	want := remaining
	if length > 0 && length < remaining {
		want = length
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(want, 10))
	w.Header().Set("X-Delion-File-Size", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	if _, err := io.CopyN(w, file, want); err != nil {
		logger.Printf("发送 %s 中断：%v", path, err)
	}
}

func HandleWrite(w http.ResponseWriter, r *http.Request) {
	path, err := api.RequireAbsPath(r.URL.Query().Get("path"))
	if err != nil {
		api.Error(w, http.StatusBadRequest, "bad_path", err.Error())
		return
	}
	dir := filepath.Dir(path)
	if r.URL.Query().Get("parents") == "1" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			api.Error(w, http.StatusBadRequest, "mkdir_failed", err.Error())
			return
		}
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		api.Error(w, http.StatusBadRequest, "no_directory", fmt.Sprintf("目录不存在：%s", dir))
		return
	}
	temp, err := os.CreateTemp(dir, ".delion-tmp-*")
	if err != nil {
		api.Error(w, http.StatusInternalServerError, "temp_failed", err.Error())
		return
	}
	tempName := temp.Name()
	defer func() {
		if tempName != "" {
			os.Remove(tempName)
		}
	}()
	size, copyErr := io.Copy(temp, r.Body)
	closeErr := temp.Close()
	if copyErr != nil || closeErr != nil {
		api.Error(w, http.StatusInternalServerError, "write_failed", fmt.Sprint(copyErr, closeErr))
		return
	}
	mode := os.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	if err := os.Chmod(tempName, mode); err != nil {
		api.Error(w, http.StatusInternalServerError, "chmod_failed", err.Error())
		return
	}
	if err := os.Rename(tempName, path); err != nil {
		api.Error(w, http.StatusInternalServerError, "rename_failed", err.Error())
		return
	}
	tempName = ""
	api.JSON(w, http.StatusOK, map[string]any{"path": path, "size": size})
}
