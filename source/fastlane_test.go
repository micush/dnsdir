package main

import (
	"context"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestFastLaneMetrics(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.Groups = nil
	s := core.NewSupervisor(context.Background(), dc)
	st := &StatusServer{sup: s}
	inject := func(on bool) {
		cfg := core.DefaultDNS()
		cfg.FastLane = on
		p := core.NewPool(cfg)
		t.Cleanup(p.Stop)
		s.PoolMu.Lock()
		s.Pools = map[int]*core.Pool{0: p}
		s.Dnss = map[int]core.DNSConfig{0: cfg}
		s.PoolMu.Unlock()
	}
	inject(false)
	if body := st.MetricsText(); !strings.Contains(body, "dnsdir_dns_queries_total") || strings.Contains(body, "dnsdir_fastlane_") {
		t.Fatalf("with Fast Lane off the pool must be listed and show no Fast Lane metric:\n%s", body)
	}
	inject(true)
	body := st.MetricsText()
	for _, m := range []string{"dnsdir_fastlane_addresses", "dnsdir_fastlane_narrowed_total", "dnsdir_fastlane_probes_total", "dnsdir_fastlane_probe_failures_total"} {
		if !strings.Contains(body, m+`{pool="shared"}`) {
			t.Errorf("metric %s missing:\n%s", m, body)
		}
	}
}
