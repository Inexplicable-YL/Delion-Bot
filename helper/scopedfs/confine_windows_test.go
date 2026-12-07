//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

func TestConfineNativeRuntimes(t *testing.T) {
	if os.Getenv("DELION_SANDBOX_E2E") != "1" {
		t.Skip("set DELION_SANDBOX_E2E=1 to run the privileged Windows sandbox integration test")
	}
	node, err := exec.LookPath("node.exe")
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(workspace, "runtime.js"), []byte(`require('node:crypto').randomBytes(16);require('node:fs').writeFileSync(process.argv[2],'ok')`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"workspace-write", "read-only"} {
		t.Run(mode, func(t *testing.T) {
			capability := sandboxSID(workspace, mode)
			temp := ""
			if mode == "workspace-write" {
				if err := grantWrite(workspace, capability); err != nil {
					t.Fatal(err)
				}
				temp, err = privateTemp(capability)
				if err != nil {
					t.Fatal(err)
				}
				defer os.RemoveAll(temp)
			}
			token, err := restrictedToken(capability)
			if err != nil {
				t.Fatal(err)
			}
			defer token.Close()
			for _, command := range []string{
				fmt.Sprintf(`"%s"`, filepath.Join(os.Getenv("SystemRoot"), "System32", "whoami.exe")),
				fmt.Sprintf(`"%s" -NoProfile -Command "Write-Output 1"`, filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")),
				fmt.Sprintf(`"%s" -e "require('node:crypto').randomBytes(16)"`, node),
			} {
				if code := runForTest(t, token, workspace, temp, command); code != 0 {
					t.Fatalf("runtime %q exit=%#x", command, code)
				}
			}
			inside := filepath.Join(workspace, mode+".txt")
			code := runForTest(t, token, workspace, temp, fmt.Sprintf(`"%s" runtime.js "%s"`, node, inside))
			if (code == 0) != (mode == "workspace-write") {
				t.Fatalf("inside write exit=%#x mode=%s", code, mode)
			}
			blocked := filepath.Join(outside, mode+".txt")
			if code := runForTest(t, token, workspace, temp, fmt.Sprintf(`"%s" runtime.js "%s"`, node, blocked)); code == 0 {
				t.Fatal("outside write unexpectedly succeeded")
			}
			if _, err := os.Stat(blocked); !os.IsNotExist(err) {
				t.Fatalf("outside path: %v", err)
			}
		})
	}
}

func sandboxCommandLine(arguments ...string) string {
	return composeCommandLine(arguments)
}

func runForTest(t *testing.T, token syscall.Token, workspace, temp, command string) uint32 {
	t.Helper()
	code, err := spawnRestricted(token, sandboxCommandLine("cmd.exe", "/d", "/s", "/c", command), workspace, environmentBlock(temp))
	if err != nil {
		t.Fatalf("spawn %q: %v", command, err)
	}
	return code
}

func TestConfineIntegration(t *testing.T) {
	if os.Getenv("DELION_SANDBOX_E2E") != "1" {
		t.Skip("set DELION_SANDBOX_E2E=1 to run the privileged Windows sandbox integration test")
	}
	workspace := t.TempDir()
	outside := t.TempDir()
	capability := sandboxSID(workspace, "workspace-write")
	if err := grantWrite(workspace, capability); err != nil {
		t.Fatalf("grant: %v", err)
	}
	temp, err := privateTemp(capability)
	if err != nil {
		t.Fatalf("temp: %v", err)
	}
	token, err := restrictedToken(capability)
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	defer token.Close()

	if code := runForTest(t, token, workspace, temp, `echo inside> inside.txt`); code != 0 {
		t.Fatalf("inside write exit=%d", code)
	}
	if _, err := os.Stat(filepath.Join(workspace, "inside.txt")); err != nil {
		t.Fatalf("inside write did not land: %v", err)
	}
	if code := runForTest(t, token, workspace, temp, `echo outside> "`+filepath.Join(outside, "blocked.txt")+`"`); code == 0 {
		t.Fatal("outside write unexpectedly succeeded")
	}
	if _, err := os.Stat(filepath.Join(outside, "blocked.txt")); err == nil {
		t.Fatal("outside write created a file")
	}
	if code := runForTest(t, token, workspace, temp, `type C:\Windows\win.ini`); code != 0 {
		t.Fatalf("outside read exit=%d", code)
	}
	if code := runForTest(t, token, workspace, temp, `exit 7`); code != 7 {
		t.Fatalf("exit code=%d want 7", code)
	}
	if code := runForTest(t, token, workspace, temp, `echo private> %TEMP%\scratch.txt`); code != 0 {
		t.Fatalf("temp write exit=%d", code)
	}
	if _, err := os.Stat(filepath.Join(temp, "scratch.txt")); err != nil {
		t.Fatalf("temp write did not land in the private directory: %v", err)
	}
	if _, err := os.Stat(filepath.Join(workspace, "scratch.txt")); err == nil {
		t.Fatal("temp write landed in the workspace")
	}
}

func TestConfineAllowsExistingEveryoneWriteAccess(t *testing.T) {
	if os.Getenv("DELION_SANDBOX_E2E") != "1" {
		t.Skip("set DELION_SANDBOX_E2E=1 to run the privileged Windows sandbox integration test")
	}
	workspace := t.TempDir()
	shared := t.TempDir()
	everyone, err := syscall.StringToSid("S-1-1-0")
	if err != nil {
		t.Fatal(err)
	}
	if err := grantWrite(shared, everyone); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"workspace-write", "read-only"} {
		token, err := restrictedToken(sandboxSID(workspace, mode))
		if err != nil {
			t.Fatal(err)
		}
		defer token.Close()
		path := filepath.Join(shared, mode+".txt")
		if code := runForTest(t, token, workspace, "", fmt.Sprintf(`echo shared> "%s"`, path)); code != 0 {
			t.Fatalf("Everyone-writable path exit=%#x mode=%s", code, mode)
		}
		if _, err := os.Stat(path); err != nil {
			t.Fatal(err)
		}
	}
}

func TestConfineReadOnlyDeniesWrites(t *testing.T) {
	if os.Getenv("DELION_SANDBOX_E2E") != "1" {
		t.Skip("set DELION_SANDBOX_E2E=1 to run the privileged Windows sandbox integration test")
	}
	workspace := t.TempDir()
	capability := sandboxSID(workspace, "read-only")
	token, err := restrictedToken(capability)
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	defer token.Close()
	code, err := spawnRestricted(token, sandboxCommandLine("cmd.exe", "/d", "/s", "/c", "echo hi> denied.txt"), workspace, environmentBlock(""))
	if err != nil {
		t.Fatalf("spawn: %v", err)
	}
	if code == 0 {
		t.Fatal("read-only write unexpectedly succeeded")
	}
	if _, err := os.Stat(filepath.Join(workspace, "denied.txt")); err == nil {
		t.Fatal("read-only write created a file")
	}
	if output, err := exec.Command("cmd.exe", "/d", "/s", "/c", "type", filepath.Join(workspace, "denied.txt")).CombinedOutput(); err == nil {
		t.Fatalf("unexpected readable output: %s", output)
	}
}

func TestGrantSurvivesRecreatedDirectory(t *testing.T) {
	if os.Getenv("DELION_SANDBOX_E2E") != "1" {
		t.Skip("set DELION_SANDBOX_E2E=1 to run the privileged Windows sandbox integration test")
	}
	parent := t.TempDir()
	workspace := filepath.Join(parent, "project")
	if err := os.Mkdir(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	capability := sandboxSID(workspace, "workspace-write")
	if err := grantWrite(workspace, capability); err != nil {
		t.Fatalf("grant: %v", err)
	}
	temp, err := privateTemp(capability)
	if err != nil {
		t.Fatalf("temp: %v", err)
	}
	token, err := restrictedToken(capability)
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	defer token.Close()
	if code := runForTest(t, token, workspace, temp, `echo first> first.txt`); code != 0 {
		t.Fatalf("first write exit=%d", code)
	}
	if err := os.RemoveAll(workspace); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := grantWrite(workspace, capability); err != nil {
		t.Fatalf("grant after recreation: %v", err)
	}
	if code := runForTest(t, token, workspace, temp, `echo second> second.txt`); code != 0 {
		t.Fatalf("write after recreation exit=%d", code)
	}
	if _, err := os.Stat(filepath.Join(workspace, "second.txt")); err != nil {
		t.Fatalf("write after recreation did not land: %v", err)
	}
}
