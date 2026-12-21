package commands

import (
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// gorilla/websocket allows only one concurrent writer, but data frames are
// sent from several goroutines (Docker events, compliance progress, shell and
// SSH-proxy output pumps). All data writes must go through wsWrite.
var wsWriteMu sync.Mutex

const wsWriteTimeout = 10 * time.Second

// wsWrite serializes data-frame writes and sets a fresh deadline for each one,
// so a deadline left behind by an earlier write can't fail this one. A failed
// write leaves the connection permanently unwritable (gorilla and crypto/tls
// both make write errors sticky), so the conn is closed to make the read loop
// return and reconnect instead of lingering half-dead.
func wsWrite(conn *websocket.Conn, data []byte) error {
	wsWriteMu.Lock()
	defer wsWriteMu.Unlock()
	if err := conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout)); err != nil {
		_ = conn.Close()
		return err
	}
	if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
		_ = conn.Close()
		return err
	}
	return nil
}
