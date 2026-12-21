package commands

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func dialEchoSink(t *testing.T) (*websocket.Conn, <-chan []byte) {
	t.Helper()
	received := make(chan []byte, 1024)
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			_, msg, err := c.ReadMessage()
			if err != nil {
				return
			}
			received <- msg
		}
	}))
	t.Cleanup(srv.Close)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn, received
}

// A deadline left in the past by an earlier writer must not fail later writes
// (this made every shell_connected ack fail with "i/o timeout").
func TestWsWriteIgnoresStaleDeadline(t *testing.T) {
	conn, received := dialEchoSink(t)
	_ = conn.SetWriteDeadline(time.Now().Add(-time.Second))

	if err := wsWrite(conn, []byte(`{"type":"shell_connected"}`)); err != nil {
		t.Fatalf("wsWrite failed with stale deadline: %v", err)
	}
	select {
	case <-received:
	case <-time.After(2 * time.Second):
		t.Fatal("message not received")
	}
}

// gorilla/websocket panics on concurrent writers; wsWrite must serialize.
func TestWsWriteConcurrent(t *testing.T) {
	conn, received := dialEchoSink(t)
	const writers, perWriter = 8, 50
	var wg sync.WaitGroup
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < perWriter; j++ {
				if err := wsWrite(conn, []byte("x")); err != nil {
					t.Errorf("wsWrite: %v", err)
					return
				}
			}
		}()
	}
	wg.Wait()
	for n := 0; n < writers*perWriter; n++ {
		select {
		case <-received:
		case <-time.After(2 * time.Second):
			t.Fatalf("received %d/%d messages", n, writers*perWriter)
		}
	}
}
