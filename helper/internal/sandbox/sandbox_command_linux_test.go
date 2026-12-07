package sandbox

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestValidateCommandRequest(t *testing.T) {
	workspace := t.TempDir()
	for _, test := range []struct {
		name    string
		command string
		mode    string
		cwd     string
		roots   []string
		message string
	}{
		{"valid", "echo hi", "workspace-write", workspace, []string{workspace}, ""},
		{"empty command", "", "workspace-write", workspace, nil, "命令输入无效"},
		{"unknown mode", "echo hi", "sandbox", workspace, nil, "沙箱模式无效"},
		{"relative cwd", "echo hi", "read-only", "relative", nil, "工作目录无效"},
		{"missing root", "echo hi", "workspace-write", workspace, []string{filepath.Join(workspace, "missing")}, "可写目录无效"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if message := validateCommandRequest(test.command, test.mode, test.cwd, test.roots); message != test.message {
				t.Fatalf("message=%q want %q", message, test.message)
			}
		})
	}
}

func runInSandbox(t *testing.T, command, mode, cwd string, roots []string) (int, string) {
	t.Helper()
	argv, err := Command(command, mode, cwd, roots)
	if err != nil {
		t.Fatal(err)
	}
	process := exec.Command(argv[0], argv[1:]...)
	process.Dir = cwd
	output, runErr := process.CombinedOutput()
	if runErr == nil {
		return 0, string(output)
	}
	exit, ok := runErr.(*exec.ExitError)
	if !ok {
		t.Fatal(runErr)
	}
	return exit.ExitCode(), string(output)
}

func TestConfinedCommandPolicy(t *testing.T) {
	if _, err := os.Stat(linuxSandboxLauncher); err != nil {
		t.Skip("bubblewrap is not installed")
	}
	workspace := t.TempDir()
	outside := t.TempDir()
	if code, output := runInSandbox(t, "printf inside > inside.txt", "workspace-write", workspace, []string{workspace}); code != 0 {
		t.Fatalf("inside write: code=%d output=%s", code, output)
	}
	if _, err := os.Stat(filepath.Join(workspace, "inside.txt")); err != nil {
		t.Fatalf("inside write did not land: %v", err)
	}
	if code, _ := runInSandbox(t, "printf outside > "+filepath.Join(outside, "blocked.txt"), "workspace-write", workspace, []string{workspace}); code == 0 {
		t.Fatal("outside write was not denied")
	}
	if _, err := os.Stat(filepath.Join(outside, "blocked.txt")); err == nil {
		t.Fatal("outside write created a file")
	}
	if code, _ := runInSandbox(t, "printf denied > denied.txt", "read-only", workspace, nil); code == 0 {
		t.Fatal("read-only write was not denied")
	}
	if code, output := runInSandbox(t, "cat /etc/hostname", "read-only", workspace, nil); code != 0 {
		t.Fatalf("outside read was not allowed: code=%d output=%s", code, output)
	}
	if code, _ := runInSandbox(t, "exit 7", "workspace-write", workspace, []string{workspace}); code != 7 {
		t.Fatalf("exit code not mirrored: %d", code)
	}
}
