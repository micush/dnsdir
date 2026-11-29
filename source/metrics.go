package main

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"dnsdir/internal/core"
)

type metricsOut struct {
	b    strings.Builder
	seen map[string]bool
}

func (m *metricsOut) add(name, kind, help string, labels string, v float64) {
	if !m.seen[name] {
		m.seen[name] = true
		fmt.Fprintf(&m.b, "# HELP %s %s\n# TYPE %s %s\n", name, help, name, kind)
	}
	if labels != "" {
		labels = "{" + labels + "}"
	}
	fmt.Fprintf(&m.b, "%s%s %g\n", name, labels, v)
}

// cert writes when a certificate runs out: as a time (for dashboards) and as seconds left (for alerts; negative once it has).
func (m *metricsOut) cert(notAfterName, leftName, which string, cm *core.CertManager) {
	if cm == nil {
		return
	}
	lc, err := cm.Current(false)
	if err != nil || lc == nil || lc.Info.NotAfter.IsZero() {
		return
	}
	l := promLabel("certificate", which)
	m.add(notAfterName, "gauge", "When the certificate runs out (unix time).", l, float64(lc.Info.NotAfter.Unix()))
	m.add(leftName, "gauge", "Seconds until the certificate runs out (negative once it has).", l, time.Until(lc.Info.NotAfter).Seconds())
}

func promLabel(k, v string) string {
	v = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(v)
	return k + `="` + v + `"`
}

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// metricsText is the page: pools (queries, answers, limits, cache, upstream servers) and gateways, per node.
func (s *StatusServer) MetricsText() string {
	m := &metricsOut{seen: map[string]bool{}}
	m.add("dnsdir_info", "gauge", "The version this node runs.", promLabel("version", core.Version()), 1)
	m.add("dnsdir_case_randomized_queries_total", "counter", "Queries sent to upstream servers with the case of the name randomised (0x20).", "", float64(core.Case0x20Sent.Load()))
	m.add("dnsdir_case_mismatch_total", "counter", "Answers that came back with the name in another case than it was sent in (not accepted).", "", float64(core.Case0x20Mismatch.Load()))
	pools := s.sup.PoolList()
	sort.Slice(pools, func(i, j int) bool { return pools[i].Key < pools[j].Key })
	for _, pi := range pools {
		name := "shared"
		if pi.Key != 0 {
			name = s.sup.GroupName(pi.Key)
			if name == "" {
				name = "group " + core.Itoa(pi.Key)
			}
		}
		pl := promLabel("pool", name)
		p := pi.Pool
		m.add("dnsdir_dns_queries_total", "counter", "Queries received.", pl, float64(p.Queries.Load()))
		m.add("dnsdir_dns_answered_total", "counter", "Queries answered.", pl, float64(p.Answered.Load()))
		m.add("dnsdir_dns_servfail_total", "counter", "Queries that failed (SERVFAIL).", pl, float64(p.Failed.Load()))
		m.add("dnsdir_dns_denied_total", "counter", "Queries refused because the client is not allowed.", pl, float64(p.Denied.Load()))
		m.add("dnsdir_dns_client_limited_total", "counter", "Queries turned away by a client rate limit.", pl, float64(p.Limited.Load()))
		m.add("dnsdir_dns_domain_limited_total", "counter", "Queries turned away by a domain rate limit.", pl, float64(p.DomainLimited.Load()))
		m.add("dnsdir_dns_any_answered_total", "counter", "ANY queries answered by any_action instead of being resolved.", pl, float64(p.AnyAnswered.Load()))
		m.add("dnsdir_dns_udp_truncated_total", "counter", "UDP answers over the size limit, sent truncated.", pl, float64(p.UDPTruncated.Load()))
		m.add("dnsdir_dns_byte_limited_total", "counter", "UDP answers held back by the client byte rate.", pl, float64(p.ByteLimited.Load()))
		m.add("dnsdir_dns_global_limited_total", "counter", "UDP queries or answers held back by the global UDP cap.", pl, float64(p.GlobalLimited.Load()))
		m.add("dnsdir_dns_using_fallback", "gauge", "1 while only fallback servers are in use.", pl, b2f(p.UsingFallback()))
		cs := p.Cache.Stats()
		if cs.On {
			m.add("dnsdir_cache_entries", "gauge", "Answers in the cache.", pl, float64(cs.Entries))
			m.add("dnsdir_cache_hits_total", "counter", "Cache hits.", pl, float64(cs.Hits))
			m.add("dnsdir_cache_misses_total", "counter", "Cache misses.", pl, float64(cs.Misses))
			m.add("dnsdir_cache_prefetched_total", "counter", "Answers refreshed in the background before they expired.", pl, float64(cs.Prefetched))
			m.add("dnsdir_cache_prefetch_failed_total", "counter", "Background refreshes that got no usable answer.", pl, float64(cs.PrefetchFailed))
		}
		if fs := p.Fl.Stats(); fs.On {
			m.add("dnsdir_fastlane_addresses", "gauge", "Addresses Fast Lane has measured or is measuring.", pl, float64(fs.Addresses))
			m.add("dnsdir_fastlane_narrowed_total", "counter", "Answers cut down to the fastest address.", pl, float64(fs.Narrowed))
			m.add("dnsdir_fastlane_probes_total", "counter", "Addresses measured by Fast Lane.", pl, float64(fs.Probes))
			m.add("dnsdir_fastlane_probe_failures_total", "counter", "Fast Lane measurements that got no answer.", pl, float64(fs.ProbeFails))
		}
		for _, sv := range s.namedServers(pi) {
			l := pl + "," + promLabel("server", sv.Addr)
			m.add("dnsdir_upstream_healthy", "gauge", "1 when the upstream server passes its tests.", l, b2f(sv.Healthy))
			m.add("dnsdir_upstream_latency_ms", "gauge", "Smoothed answer time of the upstream server.", l, sv.EWMAMS)
			m.add("dnsdir_upstream_served_total", "counter", "Queries sent to the upstream server.", l, float64(sv.Served))
			m.add("dnsdir_upstream_failures_total", "counter", "Failed probes of the upstream server.", l, float64(sv.Failures))
		}
	}
	if s.mg != nil {
		m.cert("dnsdir_certificate_not_after_timestamp_seconds", "dnsdir_certificate_expires_in_seconds", "web", s.mg.certs)
		m.cert("dnsdir_certificate_not_after_timestamp_seconds", "dnsdir_certificate_expires_in_seconds", "dns", s.mg.dnscerts)
	}
	if h := core.Hoststats.LastNow(); h.At != 0 {
		m.add("dnsdir_host_cpu_percent", "gauge", "CPU in use, all cores.", "", h.CPU)
		m.add("dnsdir_host_cpu_cores", "gauge", "CPU cores.", "", float64(h.Cores))
		for i, n := range []string{"1", "5", "15"} {
			m.add("dnsdir_host_load", "gauge", "Load average.", promLabel("minutes", n), h.Load[i])
		}
		m.add("dnsdir_host_memory_total_bytes", "gauge", "Memory installed.", "", float64(h.MemTotal))
		m.add("dnsdir_host_memory_used_bytes", "gauge", "Memory in use.", "", float64(h.MemUsed))
		m.add("dnsdir_host_swap_total_bytes", "gauge", "Swap space.", "", float64(h.SwapTotal))
		m.add("dnsdir_host_swap_used_bytes", "gauge", "Swap space in use.", "", float64(h.SwapUsed))
		m.add("dnsdir_host_disk_io_percent", "gauge", "Time the busiest disk spent on I/O.", "", h.IO)
		for _, f := range h.FS {
			l := promLabel("mount", f.Mount)
			m.add("dnsdir_host_filesystem_total_bytes", "gauge", "Size of the filesystem.", l, float64(f.Total))
			m.add("dnsdir_host_filesystem_used_bytes", "gauge", "Space used on the filesystem.", l, float64(f.Used))
			m.add("dnsdir_host_filesystem_used_percent", "gauge", "Percent of the filesystem in use.", l, f.Pct)
		}
		for _, i := range h.Ifaces {
			l := promLabel("interface", i.Name)
			m.add("dnsdir_host_interface_up", "gauge", "1 when the interface is up.", l, b2f(i.Up))
			m.add("dnsdir_host_interface_receive_bits_per_second", "gauge", "Receive rate over the last sample.", l, i.Rx)
			m.add("dnsdir_host_interface_transmit_bits_per_second", "gauge", "Transmit rate over the last sample.", l, i.Tx)
			if i.UtilPct >= 0 {
				m.add("dnsdir_host_interface_utilization_percent", "gauge", "The busier direction as a percent of the link speed.", l, i.UtilPct)
			}
		}
	}
	if s.alerts != nil {
		active, acked, opened := s.alerts.counts()
		for _, sev := range core.AlertSeverities {
			l := promLabel("severity", sev)
			m.add("dnsdir_alerts_active", "gauge", "Open alerts that nobody has acknowledged or silenced.", l, float64(active[sev]))
			m.add("dnsdir_alerts_acknowledged", "gauge", "Open alerts that someone has acknowledged (not silenced).", l, float64(acked[sev]))
		}
		m.add("dnsdir_alerts_opened_total", "counter", "Alerts opened since the history began (an alert that comes back is counted again).", "", float64(opened))
	}
	for _, r := range s.Snapshot() {
		if !r.Local {
			continue
		}
		l := promLabel("group", core.Itoa(r.GroupID)) + "," + promLabel("af", r.AF)
		m.add("dnsdir_gateway_active", "gauge", "1 when this node is the active gateway of the group.", l, b2f(r.State == "active"))
		m.add("dnsdir_gateway_dns_listening", "gauge", "1 when the DNS listener of the gateway is up.", l, b2f(r.DNSUp))
	}
	return m.b.String()
}
