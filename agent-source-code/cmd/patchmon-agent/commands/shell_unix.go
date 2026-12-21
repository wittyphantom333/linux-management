//go:build !windows

package commands

import (
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
)

type unixShellPty struct {
	tty       *os.File
	cmd       *exec.Cmd
	closeOnce sync.Once
	closeErr  error
}

func (u *unixShellPty) Read(p []byte) (int, error)  { return u.tty.Read(p) }
func (u *unixShellPty) Write(p []byte) (int, error) { return u.tty.Write(p) }

func (u *unixShellPty) Resize(cols, rows int) error {
	return pty.Setsize(u.tty, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}

// Close never blocks. Closing the master fd alone isn't enough: while the
// output pump is blocked in Read, Go defers the real close(2), so the shell
// never sees a hangup and a synchronous Wait would hang forever (this wedged
// the agent's reconnect path). Hang up the shell's whole session explicitly
// (pty.Start makes it a session leader) and reap it in the background.
func (u *unixShellPty) Close() error {
	u.closeOnce.Do(func() {
		pid := 0
		if u.cmd.Process != nil {
			pid = u.cmd.Process.Pid
			_ = syscall.Kill(-pid, syscall.SIGHUP)
		}
		u.closeErr = u.tty.Close()
		go func() {
			var killTimer *time.Timer
			if pid > 0 {
				killTimer = time.AfterFunc(5*time.Second, func() {
					_ = syscall.Kill(-pid, syscall.SIGKILL)
				})
			}
			_ = u.cmd.Wait()
			if killTimer != nil {
				killTimer.Stop()
			}
		}()
	})
	return u.closeErr
}

func spawnShell(cols, rows int, term string) (shellPty, error) {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/bash"
	}
	if _, err := os.Stat(shell); err != nil {
		shell = "/bin/sh"
	}
	cmd := exec.Command(shell)
	cmd.Env = append(os.Environ(), "TERM="+term)
	tty, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	if err != nil {
		return nil, err
	}
	return &unixShellPty{tty: tty, cmd: cmd}, nil
}
