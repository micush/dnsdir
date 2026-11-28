package web

import (
	"testing"
)

// The cluster endpoints ask the other nodes themselves, so they must not be relayable (a relayed one would ask again).
func TestClusterStatsEndpointsAreNotRelayable(t *testing.T) {
	for _, p := range []string{"/api/clusterstats?from=1h", "/api/clusterhost?from=1h"} {
		if err := ProxyAllowed("GET", p); err == nil {
			t.Errorf("%s can be relayed", p)
		}
	}
	for _, p := range []string{"/api/qstats?from=1h", "/api/host?from=1h"} {
		if err := ProxyAllowed("GET", p); err != nil {
			t.Errorf("%s cannot be relayed: %v", p, err)
		}
	}
}
