package main

import (
	"context"
	"strconv"
	"testing"

	"dnsdir/internal/core"
)

func cachePut(t *testing.T, c *core.RespCache, name string, ttl uint32) (string, []byte) {
	t.Helper()
	q := cacheQuery(name, 1, nil)
	k := key(t, c, q, false, "192.0.2.5", false)
	c.Put(k, mkResp(q, 0, [][]byte{aRR(name, ttl)}, nil, nil))
	return k, q
}

// A node that has just started fills its cache from a peer through the real cluster call.
func TestWarmStartFromAPeer(t *testing.T) {
	a, b := twoNodeCluster(t)
	d := testDNSCfg("127.0.0.1:5353")
	pa, pb := core.NewPool(d), core.NewPool(d)
	a.mg.poolOf = func(gid int) *core.Pool {
		if gid == 1 {
			return pa
		}
		return nil
	}
	b.mg.poolOf = func(gid int) *core.Pool {
		if gid == 1 {
			return pb
		}
		return nil
	}
	for i := 0; i < 50; i++ {
		cachePut(t, pa.Cache, "w"+strconv.Itoa(i)+".example.com", 600)
	}
	ctx := context.Background()
	if !b.mg.warmOne(ctx, 1) {
		t.Fatal("nothing taken from the peer")
	}
	if pb.Cache.Len() != 50 {
		t.Fatalf("B holds %d entries, want 50", pb.Cache.Len())
	}
	q := cacheQuery("w7.example.com", 1, nil)
	if pb.Cache.Get(key(t, pb.Cache, q, false, "192.0.2.5", false), q) == nil {
		t.Fatal("a taken-over entry is not served")
	}
	// a peer that is cold too, or a gateway it does not have: nothing, and no error
	if (&Mgmt{poolOf: func(int) *core.Pool { return nil }}).CacheExport(1).Entries != nil {
		t.Fatal("no pool must export nothing")
	}
	if a.mg.warmOne(ctx, 1) != true {
		t.Fatal("a node whose peer has the same entries has nothing more to take, which still counts as warm")
	}

	// other cache settings on the peer: its entries are not used
	d2 := d
	d2.CacheMaxTTL = 60
	pc := core.NewPool(d2)
	b.mg.poolOf = func(int) *core.Pool { return pc }
	if b.mg.warmOne(ctx, 1) || pc.Cache.Len() != 0 {
		t.Fatal("entries of a cache with other settings must not be taken")
	}
	// a gateway with the cache off asks nobody
	d3 := d
	d3.Cache = false
	b.mg.poolOf = func(int) *core.Pool { return core.NewPool(d3) }
	if !b.mg.warmOne(ctx, 1) {
		t.Fatal("a pool without a cache has nothing to fill")
	}
}
