package main

import (
	"path/filepath"
	"testing"
)

func TestAcquireLockIsExclusive(t *testing.T) {
	lock := filepath.Join(t.TempDir(), "lock")
	if err := acquireLock(lock); err != nil {
		t.Fatal(err)
	}

	if err := acquireLock(lock); err == nil {
		t.Fatal("第二次加锁应当失败")
	}
}
