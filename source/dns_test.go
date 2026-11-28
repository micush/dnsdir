package main

import (
	"encoding/binary"
	"io"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"dnsdir/internal/core"
)

// fakeDNS is a UDP+TCP DNS server on loopback with tunable behaviour.
type fakeDNS struct {
	addr       string
	delay      atomic.Int64 // ns
	mode       atomic.Int32 // 0 ok, 1 NXDOMAIN, 2 drop, 3 SERVFAIL
	hits       atomic.Int64
	lastQ      atomic.Value // the last question name asked (a string)
	failSuffix atomic.Value // a zone (a string): names in it are not answered (per-zone health tests)
	only       atomic.Bool  // answer only the probe names (a.example, b.example): a server that cannot resolve anything else
	lower      atomic.Bool  // write the name of the question in the answer in lower case (a server that does not keep the case)
	lastRaw    atomic.Value // the question name as it came in, case and all (a string, wire format)
	pc         net.PacketConn
	tl         net.Listener
}

func reply(q []byte, rcode int, answers int) []byte {
	r := core.ErrorResponse(q, rcode)
	if answers > 0 {
		binary.BigEndian.PutUint16(r[6:], uint16(answers))
		// one A record pointing back at the question name
		r = append(r, 0xC0, 0x0C, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1)
	}
	return r
}

func (f *fakeDNS) answer(q []byte) []byte {
	end, qok := core.QuestionEnd(q)
	if qok {
		f.lastRaw.Store(string(q[12 : end-4]))
	}
	r := f.answer0(q)
	if r != nil && qok && f.lower.Load() && len(r) >= end {
		for i := 12; i < end-4; i++ {
			if r[i] >= 'A' && r[i] <= 'Z' {
				r[i] += 0x20
			}
		}
	}
	return r
}

func (f *fakeDNS) answer0(q []byte) []byte {
	f.hits.Add(1)
	if n, _, ok := core.QuestionOf(q); ok {
		f.lastQ.Store(n)
	}
	if d := f.delay.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
	if sfx, _ := f.failSuffix.Load().(string); sfx != "" {
		if n, _, ok := core.QuestionOf(q); ok && (n == sfx || strings.HasSuffix(n, "."+sfx)) {
			return nil
		}
	}
	if f.only.Load() {
		if n, _, _ := core.QuestionOf(q); n != "a.example" && n != "b.example" {
			return nil
		}
	}
	switch f.mode.Load() {
	case 1:
		return reply(q, 3, 0)
	case 2:
		return nil
	case 3:
		return reply(q, core.RcodeServFail, 0)
	}
	return reply(q, 0, 1)
}

func newFakeDNS(t *testing.T) *fakeDNS {
	t.Helper()
	// the same port for UDP and TCP; another process may already hold the TCP side of the number, so retry
	var pc net.PacketConn
	var tl net.Listener
	for try := 0; ; try++ {
		var err error
		if pc, err = net.ListenPacket("udp4", "127.0.0.1:0"); err != nil {
			t.Fatal(err)
		}
		port := pc.LocalAddr().(*net.UDPAddr).Port
		if tl, err = net.Listen("tcp4", net.JoinHostPort("127.0.0.1", core.Itoa(port))); err == nil {
			break
		}
		pc.Close()
		if try >= 50 {
			t.Fatal(err)
		}
	}
	f := &fakeDNS{addr: pc.LocalAddr().String(), pc: pc, tl: tl}
	go func() {
		buf := make([]byte, 4096)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			q := append([]byte(nil), buf[:n]...)
			go func() {
				if r := f.answer(q); r != nil {
					pc.WriteTo(r, from)
				}
			}()
		}
	}()
	go func() {
		for {
			c, err := tl.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				var lb [2]byte
				if _, err := io.ReadFull(c, lb[:]); err != nil {
					return
				}
				q := make([]byte, binary.BigEndian.Uint16(lb[:]))
				io.ReadFull(c, q)
				if r := f.answer(q); r != nil {
					out := append([]byte{byte(len(r) >> 8), byte(len(r))}, r...)
					c.Write(out)
				}
			}()
		}
	}()
	t.Cleanup(func() { pc.Close(); tl.Close() })
	return f
}

func testDNSCfg(servers ...string) core.DNSConfig {
	d := core.DefaultDNS()
	d.Servers = servers
	d.Queries = []core.DNSQuery{{Name: "a.example", Type: "A"}, {Name: "b.example", Type: "AAAA"}}
	d.ProbeTimeoutMS = 300
	d.QueryTimeoutMS = 300
	d.FailThreshold = 1
	d.LatencyAlpha = 0.5
	return d
}
