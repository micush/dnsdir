package cluster

import (
	"testing"
)

func TestFallbackReplicatesAndSurvivesClone(t *testing.T) {
	d := testDNSCfg("10.0.0.53")
	d.FallbackServers = []string{"1.1.1.1:53"}
	c := CloneDNS(d)
	c.FallbackServers[0] = "9.9.9.9:53"
	if d.FallbackServers[0] != "1.1.1.1:53" {
		t.Fatal("cloneDNS shares the fallback slice")
	}
}
