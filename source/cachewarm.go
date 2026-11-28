package main

import (
	"context"
	"time"

	"dnsdir/internal/core"
)

// cacheExport is what this node hands to a peer that asks for gateway gid's cache.
func (m *Mgmt) CacheExport(gid int) core.CacheWire {
	if m.poolOf == nil {
		return core.CacheWire{}
	}
	p := m.poolOf(gid)
	if p == nil || p.Cache == nil {
		return core.CacheWire{}
	}
	return core.CacheWire{Print: core.CacheFingerprint(p.Cfg), Entries: p.Cache.Export(core.CacheWarmEntries, core.CacheWarmBytes, core.CacheWarmMinLeft)}
}

// warmOne asks the reachable peers in turn for gateway gid's cache and loads the first useful answer.
func (m *Mgmt) warmOne(ctx context.Context, gid int) bool {
	p := m.poolOf(gid)
	if p == nil || p.Cache == nil {
		return true // nothing to fill
	}
	want := core.CacheFingerprint(p.Cfg)
	for _, peer := range m.cl.ReachablePeers() {
		t0 := time.Now()
		var w core.CacheWire
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := m.cl.Call(cctx, peer, "POST", "/cluster/cache", core.CacheAsk{Group: gid}, &w, 10*time.Second)
		cancel()
		if err != nil || len(w.Entries) == 0 || w.Print != want {
			continue // an older version, a node that is cold too, or other cache settings
		}
		n := p.Cache.Load(w.Entries)
		core.Infof("dns: gateway %d cache filled from %s: %d of %d entries in %d ms", gid, peer.Addr, n, len(w.Entries), time.Since(t0).Milliseconds())
		return true
	}
	return false
}

// warmCaches fills the caches of this node's gateways from the cluster, in the background, once after start-up.  It
// tries a few times as the cluster comes up and then gives up quietly.
func (m *Mgmt) warmCaches(ctx context.Context, gids func() []int) {
	todo := map[int]bool{}
	for _, g := range gids() {
		todo[g] = true
	}
	for _, wait := range []time.Duration{4 * time.Second, 8 * time.Second, 15 * time.Second, 30 * time.Second} {
		if len(todo) == 0 {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		if len(m.cl.ReachablePeers()) == 0 {
			continue
		}
		for g := range todo {
			if m.warmOne(ctx, g) {
				delete(todo, g)
			}
		}
	}
}
