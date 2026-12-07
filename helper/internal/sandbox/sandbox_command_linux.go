package sandbox

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

const (
	linuxSandboxLauncher    = "/usr/bin/bwrap"
	commandLimitBytes       = 6000
	confinedCommandMaxRoots = 16
)

func Command(command, mode, cwd string, roots []string) ([]string, error) {
	if message := validateCommandRequest(command, mode, cwd, roots); message != "" {
		return nil, errors.New(message)
	}
	shell := []string{"/bin/bash", "-lc", command}
	if mode == "danger-full-access" {
		return shell, nil
	}
	launcher, err := bwrapLauncher()
	if err != nil {
		return nil, err
	}
	arguments := []string{
		launcher,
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
	return append(arguments, shell...), nil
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

func bwrapLauncher() (string, error) {
	info, err := os.Stat(linuxSandboxLauncher)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&0o022 != 0 {
		return "", errors.New("Linux 命令隔离不可用：需要系统安装 /usr/bin/bwrap")
	}
	return linuxSandboxLauncher, nil
}
