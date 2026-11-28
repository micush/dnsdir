package main

import (
	"context"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func fbCfg(servers, fallback []string) core.DNSConfig {
	d := testDNSCfg(servers...)
	d.FallbackServers = fallback
	return d
}

func TestCanvasShowsFallbackInUse(t *testing.T) {
	a, fb := newFakeDNS(t), newFakeDNS(t)
	d := fbCfg([]string{a.addr}, []string{fb.addr})
	g := core.DefaultGroup()
	g.DNSProxy, g.DNS = true, &d
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{g}
	p := core.NewPool(d)
	pools := []core.PoolInfo{{Key: 1, Groups: []int{1}, Pool: p, Cfg: d}}
	rows := []core.SnapshotRow{{GroupID: 1, AF: "v4", Local: true, State: "active", DNSUp: true}}

	p.ProbeNow(context.Background())
	cv := buildCanvas(dc, rows, pools)
	if cv[0].Status != "ok" || cv[0].UsingFallback || len(cv[0].Fallback) != 1 {
		t.Fatalf("normal server up: %+v", cv[0])
	}
	if c := cv[0].FallbackCheck[fb.addr]; c == nil || !c.Answering {
		t.Fatalf("the canvas carries the fallback's check: %+v", cv[0].FallbackCheck)
	}
	a.mode.Store(2)
	p.ProbeNow(context.Background())
	cv = buildCanvas(dc, rows, pools)
	if cv[0].Status != "warn" || !cv[0].UsingFallback || !strings.Contains(cv[0].Families[0].Detail, "fallback") {
		t.Fatalf("every server down, fallback up must be amber and say so: %+v", cv[0])
	}
}

func TestCanvasEditFallback(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{core.DefaultGroup()}
	edit := func(action, srv string) error {
		_, err := applyCanvasEdit(dc, core.CanvasEdit{Action: action, Kind: "fallback", Group: 1, Server: srv})
		return err
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "add", Kind: "server", Group: 1, Server: "8.8.8.8", Name: "google.com"}); err != nil {
		t.Fatal(err)
	}
	if err := edit("add", "1.1.1.1"); err != nil {
		t.Fatal(err)
	}
	if got := dc.Groups[0].DNS.FallbackServers; len(got) != 1 || got[0] != "1.1.1.1:53" {
		t.Fatalf("fallbacks %v", got)
	}
	if edit("add", "1.1.1.1") == nil {
		t.Fatal("a second add of the same fallback must be refused")
	}
	if edit("add", "8.8.8.8") == nil {
		t.Fatal("a normal server cannot also be a fallback")
	}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := edit("del", "9.9.9.9"); err == nil {
		t.Fatal("deleting an unknown fallback must fail")
	}
	if err := edit("del", "1.1.1.1"); err != nil || dc.Groups[0].DNS.FallbackServers != nil {
		t.Fatalf("delete: %v %v", err, dc.Groups[0].DNS.FallbackServers)
	}
}
