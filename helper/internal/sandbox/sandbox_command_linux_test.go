package sandbox

import (
	"os"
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

func TestConfinedCommandPolicy(t *testing.T) {
	if _, err := os.Stat(linuxSandboxLauncher); err != nil {
		t.Skip("bubblewrap is not installed")
	}
	workspace := t.TempDir()
	outside := t.TempDir()
	write := runConfinedCommand(t.Context(), "printf inside > inside.txt", "workspace-write", workspace, []string{workspace})
	if write.Error != "" || write.ExitCode == nil || *write.ExitCode != 0 {
		t.Fatalf("inside write: %+v", write)
	}
	if _, err := os.Stat(filepath.Join(workspace, "inside.txt")); err != nil {
		t.Fatalf("inside write did not land: %v", err)
	}
	blocked := runConfinedCommand(t.Context(), "printf outside > "+filepath.Join(outside, "blocked.txt"), "workspace-write", workspace, []string{workspace})
	if blocked.ExitCode == nil || *blocked.ExitCode == 0 {
		t.Fatalf("outside write was not denied: %+v", blocked)
	}
	if _, err := os.Stat(filepath.Join(outside, "blocked.txt")); err == nil {
		t.Fatal("outside write created a file")
	}
	readOnly := runConfinedCommand(t.Context(), "printf denied > denied.txt", "read-only", workspace, nil)
	if readOnly.ExitCode == nil || *readOnly.ExitCode == 0 {
		t.Fatalf("read-only write was not denied: %+v", readOnly)
	}
	if result := runConfinedCommand(t.Context(), "cat /etc/hostname", "read-only", workspace, nil); result.Error != "" || result.ExitCode == nil || *result.ExitCode != 0 {
		t.Fatalf("outside read was not allowed: %+v", result)
	}
	if result := runConfinedCommand(t.Context(), "exit 7", "workspace-write", workspace, []string{workspace}); result.ExitCode == nil || *result.ExitCode != 7 {
		t.Fatalf("exit code not mirrored: %+v", result)
	}
}
