package core

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestPerServerQueriesAndHostnames(t *testing.T) {
	var d DNSConfig
	in := `{"servers":["8.8.8.8","dns.example.com","9.9.9.9:5353"],
		"queries":[],
		"server_queries":{"8.8.8.8":["google.com","microsoft.com"],"dns.example.com":["apple.com"],"9.9.9.9:5353":[{"name":"ford.com","type":"AAAA"}]}}`
	if err := json.Unmarshal([]byte(in), &d); err != nil {
		t.Fatal(err)
	}
	if err := d.Validate(); err != nil {
		t.Fatal(err)
	}
	if got := d.Servers[1]; got != "dns.example.com:53" {
		t.Fatalf("hostname normalised to %q", got)
	}
	if q := d.QueriesFor("8.8.8.8:53"); len(q) != 2 || q[0].Name != "google.com" {
		t.Fatalf("queriesFor(8.8.8.8) = %v", q)
	}
	if q := d.QueriesFor("9.9.9.9:5353"); len(q) != 1 || q[0].Type != "AAAA" {
		t.Fatalf("queriesFor(9.9.9.9) = %v", q)
	}

	// a server without any queries (own or global) is refused
	bad := testDNSCfg("1.1.1.1", "2.2.2.2")
	bad.ServerQueries = map[string][]DNSQuery{"2.2.2.2": {}}
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "2.2.2.2") {
		t.Fatalf("empty per-server list must be refused: %v", err)
	}
	// ...but a server with no list of its own falls back to the global queries
	ok := testDNSCfg("1.1.1.1", "2.2.2.2")
	ok.ServerQueries = map[string][]DNSQuery{"2.2.2.2": {{Name: "x.example", Type: "A"}}}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	if len(ok.QueriesFor("1.1.1.1:53")) != 2 {
		t.Fatal("global queries must apply to servers without their own")
	}
	// an entry for a server that is not in the list is a typo, not silently ignored
	typo := testDNSCfg("1.1.1.1")
	typo.ServerQueries = map[string][]DNSQuery{"3.3.3.3": {{Name: "x.example", Type: "A"}}}
	if err := typo.Validate(); err == nil {
		t.Fatal("server_queries for an unknown server must be refused")
	}
	for _, s := range []string{"not a host!", "a..b", "-x.com", "1.2.3.4:99999"} {
		if _, err := NormalizeServer(s); err == nil {
			t.Errorf("normalizeServer(%q) must fail", s)
		}
	}
}

func TestGroupsKeyMeaning(t *testing.T) {
	load := func(js string) *DaemonConfig {
		t.Helper()
		dc := NewDaemonConfig()
		if err := json.Unmarshal([]byte(js), dc); err != nil {
			t.Fatal(err)
		}
		return dc
	}
	if n := len(load(`{}`).Groups); n != 1 {
		t.Fatalf("absent groups = default group, got %d", n)
	}
	if n := len(load(`{"groups":null}`).Groups); n != 1 {
		t.Fatalf("null groups = default group, got %d", n)
	}
	dc := load(`{"groups":[]}`)
	if dc.Groups == nil || len(dc.Groups) != 0 {
		t.Fatalf("explicit empty groups must stay empty: %v", dc.Groups)
	}
	if err := dc.Validate(); err != nil {
		t.Fatalf("a config with no gateways is valid: %v", err)
	}
	// and it survives a save/load round trip as [] (not null, not the default)
	path := t.TempDir() + "/c.json"
	if err := dc.Save(path); err != nil {
		t.Fatal(err)
	}
	back, err := LoadConfig(path)
	if err != nil || len(back.Groups) != 0 {
		t.Fatalf("round trip: %v %v", back, err)
	}
}

func TestDuplicateSharedAddressRefused(t *testing.T) {
	dc := NewDaemonConfig()
	g2 := DefaultGroup()
	g2.GroupID = 2
	dc.Groups = append(dc.Groups, g2) // same 10.0.0.1/24 as group 1
	err := dc.Validate()
	if err == nil || !strings.Contains(err.Error(), "shared address") {
		t.Fatalf("two gateways on one address must be refused: %v", err)
	}
	dc.Groups[1].VIP4 = "10.0.1.1/24"
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestPoolProbesEachServerWithItsOwnQueries(t *testing.T) {
	a, b := newFakeDNS(t), newFakeDNS(t)
	cfg := testDNSCfg(a.addr, b.addr)
	cfg.Queries = nil
	cfg.ServerQueries = map[string][]DNSQuery{
		a.addr: {{Name: "one.example", Type: "A"}},
		b.addr: {{Name: "two.example", Type: "A"}, {Name: "three.example", Type: "AAAA"}, {Name: "four.example", Type: "A"}},
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	p := NewPool(cfg)
	p.ProbeNow(context.Background())
	if a.hits.Load() != 1 || b.hits.Load() != 3 {
		t.Fatalf("probes sent: a=%d b=%d (want 1 and 3)", a.hits.Load(), b.hits.Load())
	}
	for _, s := range p.Snapshot() {
		want := 1
		if s.Addr == b.addr {
			want = 3
		}
		if len(s.Tests) != want {
			t.Fatalf("%s: %d tests, want %d", s.Addr, len(s.Tests), want)
		}
		for _, ts := range s.Tests {
			if !ts.OK {
				t.Fatalf("%s: %v failed: %s", s.Addr, ts, ts.Error)
			}
		}
	}
	// when the server stops answering, every test shows the failure
	b.mode.Store(3)
	p.ProbeNow(context.Background())
	for _, s := range p.Snapshot() {
		if s.Addr != b.addr {
			continue
		}
		if s.Healthy {
			t.Fatal("b must be down")
		}
		for _, ts := range s.Tests {
			if ts.OK || ts.Error == "" {
				t.Fatalf("test should fail with a reason: %+v", ts)
			}
		}
	}
}

func TestSupervisorPerGroupPools(t *testing.T) {
	a, b, shared := newFakeDNS(t), newFakeDNS(t), newFakeDNS(t)
	mk := func(id int, vip string, own *DNSConfig) GroupConfig {
		g := DefaultGroup()
		g.GroupID, g.VIP4, g.DNSProxy, g.DNS = id, vip, true, own
		return g
	}
	da, db := testDNSCfg(a.addr), testDNSCfg(b.addr)
	dc := NewDaemonConfig()
	dc.DNS = testDNSCfg(shared.addr)
	dc.Groups = []GroupConfig{mk(1, "10.1.0.1/24", &da), mk(2, "10.2.0.1/24", &db), mk(3, "10.3.0.1/24", nil)}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	s := NewSupervisor(context.Background(), dc)
	changed := s.RefreshPool(dc, true)
	t.Cleanup(func() { s.StopAll() })
	if len(changed) != 0 {
		t.Fatalf("nothing had a port before: %v", changed)
	}
	if n := len(s.PoolList()); n != 3 {
		t.Fatalf("want 3 pools (two own + shared), got %d", n)
	}
	addrOf := func(gid int) string { return s.PoolFor(gid).Servers[0].Addr }
	if addrOf(1) != a.addr || addrOf(2) != b.addr || addrOf(3) != shared.addr {
		t.Fatalf("groups use the wrong pools: %s %s %s", addrOf(1), addrOf(2), addrOf(3))
	}
	// an unchanged pool is kept (same object), a changed one replaced, a removed one stopped
	p1, p2 := s.PoolFor(1), s.PoolFor(2)
	nu := *dc
	db2 := da
	db2.ListenPort = 5300
	nu.Groups = []GroupConfig{mk(1, "10.1.0.1/24", &da), mk(2, "10.2.0.1/24", &db2)}
	ch := s.RefreshPool(&nu, true)
	if s.PoolFor(1) != p1 {
		t.Fatal("unchanged pool must be kept")
	}
	if s.PoolFor(2) == p2 {
		t.Fatal("changed pool must be replaced")
	}
	if !ch[2] || ch[1] {
		t.Fatalf("only group 2 changed its port: %v", ch)
	}
	if s.PoolFor(3) != nil || len(s.PoolList()) != 2 {
		t.Fatal("removed group's pool must be gone")
	}
	if s.DnsFor(2).ListenPort != 5300 {
		t.Fatal("dnsFor must follow the new settings")
	}
}
