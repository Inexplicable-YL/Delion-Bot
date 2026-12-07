package sandbox

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/Inexplicable-YL/delion-bot/helper/internal/api"
)

const (
	linuxSandboxLauncher    = "/usr/bin/bwrap"
	commandOutputLimit      = 128 * 1024
	commandLimitBytes       = 6000
	confinedCommandMaxBody  = 64 * 1024
	confinedCommandMaxRoots = 16
)

type commandResult struct {
	ExitCode *int   `json:"exitCode"`
	Output   string `json:"output"`
	Error    string `json:"error,omitempty"`
}

type commandOutput struct {
	buffer    bytes.Buffer
	truncated bool
}

func (output *commandOutput) Write(p []byte) (int, error) {
	remaining := commandOutputLimit - output.buffer.Len()
	if len(p) > remaining {
		output.buffer.Write(p[:remaining])
		output.truncated = true
		return remaining, errors.New("sandbox command output limit")
	}
	return output.buffer.Write(p)
}

func HandleConfinedCommand(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Command string
		Mode    string
		Cwd     string
		Roots   []string
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, confinedCommandMaxBody)).Decode(&input); err != nil {
		api.Error(w, http.StatusBadRequest, "bad_request", "命令输入无效")
		return
	}
	if message := validateCommandRequest(input.Command, input.Mode, input.Cwd, input.Roots); message != "" {
		api.Error(w, http.StatusBadRequest, "bad_request", message)
		return
	}
	api.JSON(w, http.StatusOK, runConfinedCommand(r.Context(), input.Command, input.Mode, input.Cwd, input.Roots))
}

func validateCommandRequest(command, mode, cwd string, roots []string) string {
	if command == "" || len(command) > commandLimitBytes || strings.ContainsRune(command, '\x00') {
		return "命令输入无效"
	}
	switch mode {
	case "read-only", "workspace-write", "danger-full-access":
	default:
		return "沙箱模式无效"
	}
	if !absoluteDirectory(cwd) {
		return "工作目录无效"
	}
	if len(roots) > confinedCommandMaxRoots {
		return "可写目录过多"
	}
	for _, root := range roots {
		if !absoluteDirectory(root) {
			return "可写目录无效"
		}
	}
	return ""
}

func absoluteDirectory(path string) bool {
	if !filepath.IsAbs(path) || strings.ContainsRune(path, '\x00') {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func runConfinedCommand(ctx context.Context, command, mode, cwd string, roots []string) commandResult {
	shell := []string{"/bin/bash", "-lc", command}
	if mode == "danger-full-access" {
		return runProcess(ctx, shell, cwd, os.Environ())
	}
	launcher, err := bwrapLauncher()
	if err != nil {
		return commandResult{Error: err.Error()}
	}
	arguments := []string{
		"--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
		"--unshare-pid", "--die-with-parent", "--chdir", cwd,
	}
	if mode == "workspace-write" {
		arguments = append(arguments, "--tmpfs", "/tmp")
		for _, root := range roots {
			arguments = append(arguments, "--bind", root, root)
		}
	}
	arguments = append(arguments, "--")
	arguments = append(arguments, shell...)
	return runProcess(ctx, append([]string{launcher}, arguments...), cwd, os.Environ())
}

func bwrapLauncher() (string, error) {
	info, err := os.Stat(linuxSandboxLauncher)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&0o022 != 0 {
		return "", errors.New("Linux 命令隔离不可用：需要系统安装 /usr/bin/bwrap")
	}
	return linuxSandboxLauncher, nil
}

func runProcess(ctx context.Context, argv []string, cwd string, environment []string) commandResult {
	child := exec.CommandContext(ctx, argv[0], argv[1:]...)
	child.Dir = cwd
	child.Env = environment
	var output commandOutput
	child.Stdout = &output
	child.Stderr = &output
	err := child.Run()
	if ctx.Err() != nil {
		return commandResult{Error: "命令已取消或超时"}
	}
	if output.truncated {
		return commandResult{Error: "命令输出超过限制"}
	}
	if child.ProcessState == nil {
		return commandResult{Error: err.Error()}
	}
	if err != nil {
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			return commandResult{Error: err.Error()}
		}
	}
	code := child.ProcessState.ExitCode()
	return commandResult{ExitCode: &code, Output: output.buffer.String()}
}
