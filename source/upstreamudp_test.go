package main

import (
	"net"
	"sync"
	"sync/atomic"
	"testing"

	"dnsdir/internal/core"
)

// udpStub is a UDP server whose answer to each packet is decided by fn (nil result = no answer); it records the
// source address of every packet and how many it saw.
type udpStub struct {
	pc    net.PacketConn
	addr  string
	n     atomic.Int64
	mu    sync.Mutex
	froms map[string]bool
}

func newUDPStub(t *testing.T, fn func(q []byte, reply func([]byte))) *udpStub {
	t.Helper()
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &udpStub{pc: pc, addr: pc.LocalAddr().String(), froms: map[string]bool{}}
	go func() {
		buf := make([]byte, 4096)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			s.n.Add(1)
			s.mu.Lock()
			s.froms[from.String()] = true
			s.mu.Unlock()
			q := append([]byte(nil), buf[:n]...)
			go fn(q, func(r []byte) { pc.WriteTo(r, from) })
		}
	}()
	t.Cleanup(func() { pc.Close(); core.UpstreamSockets.CloseAll() })
	return s
}

func answerTo(q []byte) []byte {
	r := append([]byte(nil), q...)
	r[2] |= 0x80
	r[7] = 1 // one answer
	return append(r, 0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1)
}
