//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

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
