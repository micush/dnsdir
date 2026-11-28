package core

import (
	"context"
	"strconv"
	"testing"
	"time"
)

func cachePut(t *testing.T, c *RespCache, name string, ttl uint32) (string, []byte) {
	t.Helper()
	q := cacheQuery(name, 1, nil)
	k := key(t, c, q, false, "192.0.2.5", false)
	c.Put(k, mkResp(q, 0, [][]byte{aRR(name, ttl)}, nil, nil))
	return k, q
}

// A pool rebuilt because its servers changed keeps the cache; changing the cache itself starts a new one.
func TestCacheSurvivesAPoolRebuild(t *testing.T) {
	a, b := newFakeDNS(t), newFakeDNS(t)
	d := testDNSCfg(a.addr)
	g := DefaultGroup()
	g.Interface, g.DNSProxy = "dnsdirnone0", true
	dc := NewDaemonConfig()
	dc.DNS = d
	dc.Groups = []GroupConfig{g}
	s := NewSupervisor(context.Background(), dc)
	t.Cleanup(s.StopAll)
	s.RefreshPool(dc, true)
	p1 := s.PoolFor(1)
	k, q := cachePut(t, p1.Cache, "www.example.com", 300)

	// a server is added: a new pool, the same cache with its entry
	nu := *dc
	nu.DNS = testDNSCfg(a.addr, b.addr)
	s.RefreshPool(&nu, true)
	p2 := s.PoolFor(1)
	if p2 == p1 {
		t.Fatal("adding a server must build a new pool")
	}
	if p2.Cache != p1.Cache || p2.Cache.Get(k, q) == nil {
		t.Fatal("the cache did not follow the rebuilt pool")
	}

	// a server is removed (or paused: the same to the pool): still there
	nu2 := *dc
	nu2.DNS = testDNSCfg(b.addr)
	s.RefreshPool(&nu2, true)
	if p3 := s.PoolFor(1); p3 == p2 || p3.Cache != p1.Cache {
		t.Fatal("removing a server must keep the cache")
	}

	// a different cache size, TTL limit or client-subnet setting: empty
	for name, mut := range map[string]func(*DNSConfig){
		"size":  func(c *DNSConfig) { c.CacheEntries = 500 },
		"ttl":   func(c *DNSConfig) { c.CacheMaxTTL = 60 },
		"ecs":   func(c *DNSConfig) { c.ECSPrefix4 = 16 },
		"ecsOn": func(c *DNSConfig) { c.ECS = false },
	} {
		n := *dc
		n.DNS = testDNSCfg(b.addr)
		mut(&n.DNS)
		old := s.PoolFor(1).Cache
		s.RefreshPool(&n, true)
		if c := s.PoolFor(1).Cache; c == old || c.Len() != 0 {
			t.Fatalf("%s changed but the cache was kept", name)
		}
		s.RefreshPool(&nu2, true) // back, for the next one (a new cache again)
		cachePut(t, s.PoolFor(1).Cache, "www.example.com", 300)
	}

	// switched off and on again: empty
	off := *dc
	off.DNS = testDNSCfg(b.addr)
	off.DNS.Cache = false
	s.RefreshPool(&off, true)
	if s.PoolFor(1).Cache != nil {
		t.Fatal("cache off must mean no cache")
	}
	s.RefreshPool(&nu2, true)
	if s.PoolFor(1).Cache == nil || s.PoolFor(1).Cache.Len() != 0 {
		t.Fatal("on again must start empty")
	}
}

func TestCacheExportAndLoad(t *testing.T) {
	src, srcNow := newTestCache(100, 3600)
	for i := 0; i < 5; i++ {
		cachePut(t, src, "n"+strconv.Itoa(i)+".example.com", 300)
	}
	cachePut(t, src, "short.example.com", 3) // would expire within the warm-start margin
	*srcNow = srcNow.Add(2 * time.Second)
	ex := src.Export(100, 1<<20, CacheWarmMinLeft)
	if len(ex) != 5 {
		t.Fatalf("exported %d entries, want the 5 with time left", len(ex))
	}
	if ex[0].Age != 2000 {
		t.Fatalf("age %d ms, want 2000", ex[0].Age)
	}
	if got := src.Export(2, 1<<20, CacheWarmMinLeft); len(got) != 2 {
		t.Fatalf("count cap: %d", len(got))
	}
	if got := src.Export(100, 1, CacheWarmMinLeft); len(got) != 0 {
		t.Fatalf("byte cap: %d", len(got))
	}

	dst, dstNow := newTestCache(100, 3600)
	if n := dst.Load(ex); n != 5 || dst.Len() != 5 {
		t.Fatalf("loaded %d, holds %d", n, dst.Len())
	}
	// the TTL goes on counting from the age it had: 300 s entry, 2 s old there, 10 s more here
	*dstNow = dstNow.Add(10 * time.Second)
	q := cacheQuery("n0.example.com", 1, nil)
	k := key(t, dst, q, false, "192.0.2.5", false)
	got := dst.Get(k, q)
	if got == nil {
		t.Fatal("a loaded entry is not served")
	}
	if tt := ttlsOf(t, got); len(tt) != 1 || tt[0] != 288 {
		t.Fatalf("ttl %v, want 288", tt)
	}
	*dstNow = dstNow.Add(300 * time.Second)
	if dst.Get(k, q) != nil {
		t.Fatal("served after its TTL ran out")
	}

	// an entry this node has is never replaced, and a full cache takes nothing more
	full, _ := newTestCache(100, 3600)
	k0, _ := cachePut(t, full, "n0.example.com", 100)
	if n := full.Load(ex); n != 4 {
		t.Fatalf("loaded %d on top of an existing entry, want 4", n)
	}
	if tt := ttlsOf(t, full.Get(k0, cacheQuery("n0.example.com", 1, nil))); tt[0] != 100 {
		t.Fatalf("an entry of this node was replaced: %v", tt)
	}
	tiny, _ := newTestCache(100, 3600)
	tiny.shards[0].max = 2
	if n := tiny.Load(ex); n != 2 || tiny.Len() != 2 {
		t.Fatalf("a full shard took %d", n)
	}
	// a taken-over entry is the first to go when clients fill the cache
	lru, _ := newTestCache(100, 3600)
	lru.shards[0].max = 3
	lru.Load(ex[:2])
	cachePut(t, lru, "x1.example.com", 300)
	cachePut(t, lru, "x2.example.com", 300)
	if lru.Len() != 3 {
		t.Fatalf("holds %d", lru.Len())
	}

	// rubbish is skipped, not stored: no key, a message that is too short or not an answer, a negative or an expired age
	bad := []cacheWireEntry{{Key: "", Msg: ex[0].Msg}, {Key: "k", Msg: []byte{1, 2, 3}}, {Key: "k2", Msg: make([]byte, 40)},
		{Key: ex[0].Key, Msg: ex[0].Msg, Age: -5}, {Key: ex[1].Key, Msg: ex[1].Msg, Age: 3600 * 1000}}
	chk, _ := newTestCache(100, 3600)
	if n := chk.Load(bad); n != 0 || chk.Len() != 0 {
		t.Fatalf("rubbish loaded: %d", n)
	}
	if n := chk.Load(append(bad, ex[2])); n != 1 {
		t.Fatalf("one good entry among rubbish: %d", n)
	}
}
