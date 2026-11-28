package cluster

import (
	"testing"

	"dnsdir/internal/core"
)

func TestFailureCacheConfig(t *testing.T) {
	d := core.DefaultDNS()
	if d.FailureCacheSeconds != 60 {
		t.Fatalf("the default is a minute: %d", d.FailureCacheSeconds)
	}
	for _, v := range []int{0, 1, 60, 300} {
		d.FailureCacheSeconds = v
		if err := d.Validate(); err != nil {
			t.Errorf("%d should be allowed: %v", v, err)
		}
	}
	for _, v := range []int{-1, 301} {
		d.FailureCacheSeconds = v
		if d.Validate() == nil {
			t.Errorf("%d should be refused", v)
		}
	}
	// the DNS block is shared as a whole, so the value follows the primary
	dc := core.NewDaemonConfig()
	dc.Groups = nil
	dc.DNS.FailureCacheSeconds = 120
	rep := core.NewDaemonConfig()
	rep.Groups = nil
	if changed, err := MergeShared(rep, SharedOf(dc), nil); err != nil || !changed || rep.DNS.FailureCacheSeconds != 120 {
		t.Fatalf("replicated: %v %v %d", changed, err, rep.DNS.FailureCacheSeconds)
	}
}
