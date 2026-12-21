//go:build !windows

package commands

import (
	"syscall"
	"testing"
	"time"
)

// Closing a shell while its output pump is blocked in Read must neither
// block nor leave the shell running (this wedged the agent's reconnect).
func TestUnixShellCloseWithBlockedReader(t *testing.T) {
	sh, err := spawnShell(80, 24, "xterm")
	if err != nil {
		t.Skipf("cannot spawn pty shell: %v", err)
	}
	pid := sh.(*unixShellPty).cmd.Process.Pid

	go func() {
		buf := make([]byte, 1024)
		for {
			if _, err := sh.Read(buf); err != nil {
				return
			}
		}
	}()
	time.Sleep(200 * time.Millisecond) // let the reader block

	closed := make(chan struct{})
	go func() {
		_ = sh.Close()
		_ = sh.Close() // idempotent
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("Close blocked")
	}

	deadline := time.Now().Add(7 * time.Second)
	for syscall.Kill(pid, 0) == nil {
		if time.Now().After(deadline) {
			t.Fatalf("shell pid %d still running after Close", pid)
		}
		time.Sleep(100 * time.Millisecond)
	}
}
