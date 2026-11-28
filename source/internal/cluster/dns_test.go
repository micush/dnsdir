package cluster

import (
	"dnsdir/internal/core"
)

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
