package core

import (
	"bytes"
	"encoding/json"
	"net"
	"net/netip"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMinPasswordLengthConfig(t *testing.T) {
	w := DefaultWeb()
	if w.MinPassword() != 8 || w.Validate() != nil {
		t.Fatalf("default: %d %v", w.MinPassword(), w.Validate())
	}
	for _, bad := range []int{-1, 129, 100000} {
		w.MinPasswordLength = bad
		if w.Validate() == nil {
			t.Errorf("min_password_length %d accepted", bad)
		}
	}
	for _, good := range []int{0, 1, 8, 128} {
		w.MinPasswordLength = good
		if err := w.Validate(); err != nil {
			t.Errorf("min_password_length %d refused: %v", good, err)
		}
	}
	// an unset value is not written, so an older version can still read the file
	b, _ := json.Marshal(DefaultWeb())
	if strings.Contains(string(b), "min_password_length") {
		t.Fatalf("the default is written to the config: %s", b)
	}
	var back WebConfig
	if err := json.Unmarshal([]byte(`{"min_password_length": 10}`), &back); err != nil || back.MinPassword() != 10 {
		t.Fatalf("reading it back: %v %d", err, back.MinPassword())
	}
}

// ── TCP and DoT ──────────────────────────────────────────────────────────────

func TestStreamConnectionLimits(t *testing.T) {
	f := NewDNSFrontend(netip.MustParseAddr("127.0.0.1"), 0, nil)
	a := netip.MustParseAddr("192.0.2.1")
	var keys []netip.Addr
	for i := 0; i < maxStreamPerClient; i++ {
		k, ok := f.streamAcquire(a)
		if !ok {
			t.Fatalf("connection %d refused below the per-client limit", i)
		}
		keys = append(keys, k)
	}
	if _, ok := f.streamAcquire(a); ok {
		t.Fatal("a client went over the per-client limit")
	}
	if _, ok := f.streamAcquire(netip.MustParseAddr("192.0.2.2")); !ok {
		t.Fatal("another client was refused")
	}
	f.streamRelease(keys[0])
	if _, ok := f.streamAcquire(a); !ok {
		t.Fatal("a released slot was not free again")
	}
	// an IPv6 client is one /64
	for i := 0; i < maxStreamPerClient; i++ {
		if _, ok := f.streamAcquire(netip.MustParseAddr("2001:db8:1:2::" + strconv.Itoa(i+1))); !ok {
			t.Fatalf("v6 connection %d refused", i)
		}
	}
	if _, ok := f.streamAcquire(netip.MustParseAddr("2001:db8:1:2:ffff::9")); ok {
		t.Fatal("a /64 went over the per-client limit using other addresses of it")
	}
	// the node itself is not limited per client
	for i := 0; i < maxStreamPerClient+10; i++ {
		if _, ok := f.streamAcquire(netip.MustParseAddr("127.0.0.1")); !ok {
			t.Fatal("loopback was limited")
		}
	}
}

func TestStreamTotalLimit(t *testing.T) {
	f := NewDNSFrontend(netip.MustParseAddr("127.0.0.1"), 0, nil)
	n := 0
	for i := 0; ; i++ {
		a := netip.AddrFrom4([4]byte{10, byte(i >> 16), byte(i >> 8), byte(i)})
		if _, ok := f.streamAcquire(a); !ok {
			break
		}
		if n++; n > maxStreamConns+1 {
			t.Fatal("no total limit")
		}
	}
	if n != maxStreamConns {
		t.Fatalf("stopped at %d connections, want %d", n, maxStreamConns)
	}
}

// A client that announces a large message and sends none of it must not cost the whole announced size.
func TestStreamMessageIsReadIncrementally(t *testing.T) {
	cs, cc := net.Pipe()
	defer cs.Close()
	defer cc.Close()
	done := make(chan error, 1)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	go func() {
		_, _, err := readStreamMessage(cs, 65000)
		done <- err
	}()
	cc.Write(make([]byte, 100)) // 100 of the 65000 bytes announced
	time.Sleep(50 * time.Millisecond)
	runtime.ReadMemStats(&after)
	if grown := after.TotalAlloc - before.TotalAlloc; grown > 32<<10 {
		t.Fatalf("%d bytes allocated for a message of which 100 bytes arrived", grown)
	}
	cc.Close()
	if err := <-done; err == nil {
		t.Fatal("a cut-off message was accepted")
	}

	// whole messages come out intact, small ones in a pooled buffer
	for _, n := range []int{12, queryBufSize, queryBufSize + 1, 5 * readChunk, 65535} {
		cs, cc := net.Pipe()
		want := make([]byte, n)
		for i := range want {
			want[i] = byte(i * 7)
		}
		go func() { cc.Write(want); cc.Close() }()
		got, bp, err := readStreamMessage(cs, n)
		cs.Close()
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("n=%d: err=%v equal=%v", n, err, bytes.Equal(got, want))
		}
		if (n <= queryBufSize) != (bp != nil) {
			t.Fatalf("n=%d: pooled=%v", n, bp != nil)
		}
		if bp != nil {
			queryBufs.Put(bp)
		}
	}
}

func TestStreamShorterThanAHeaderClosesTheConnection(t *testing.T) {
	st := newUDPStub(t, func(q []byte, reply func([]byte)) { reply(answerTo(q)) })
	_, srv := startFrontend(t, st)
	c, err := net.Dial("tcp", srv)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Write([]byte{0, 5, 1, 2, 3, 4, 5})
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	// closed by the server: an end of stream, or a reset when it still held bytes of ours; not a timeout
	_, err = c.Read(make([]byte, 1))
	if ne, ok := err.(net.Error); err == nil || ok && ne.Timeout() {
		t.Fatalf("expected the connection to be closed, got %v", err)
	}
}
