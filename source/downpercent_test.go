package main

import (
	"context"
	"net"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

// nameDNS answers every query except those for names that start with "bad", which get NXDOMAIN.
func nameDNS(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		buf := make([]byte, 1500)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			q := append([]byte(nil), buf[:n]...)
			name, _, _ := core.ReadName(q, 12)
			if strings.HasPrefix(name, "bad") {
				pc.WriteTo(reply(q, 3, 0), from)
			} else {
				pc.WriteTo(reply(q, 0, 1), from)
			}
		}
	}()
	t.Cleanup(func() { pc.Close() })
	return pc.LocalAddr().String()
}

func TestCanvasShowsDegradedForAFailingDomain(t *testing.T) {
	addr := nameDNS(t)
	d := testDNSCfg(addr)
	d.Queries = []core.DNSQuery{{Name: "a.example", Type: "A"}, {Name: "b.example", Type: "A"}, {Name: "bad1.example", Type: "A"}}
	g := core.DefaultGroup()
	g.DNSProxy, g.DNS = true, &d
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{g}
	s := core.NewSupervisor(context.Background(), dc)
	s.RefreshPool(dc, true)
	t.Cleanup(func() { s.StopAll() })
	rows := []core.SnapshotRow{{GroupID: 1, AF: "v4", Local: true, State: "active", DNSUp: true}}
	cv := buildCanvas(dc, rows, s.PoolList())
	sv := cv[0].Servers[0]
	if sv.Status != "warn" || !strings.Contains(sv.Detail, "1 test(s) failing") {
		t.Fatalf("a server with one of three domains failing is degraded (amber), got %s: %s", sv.Status, sv.Detail)
	}
	if cv[0].Status == "bad" {
		t.Fatalf("the gateway must not be red while a server is in use: %s", cv[0].Detail)
	}
}
