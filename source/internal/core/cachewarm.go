package core

import (
	"fmt"
	"sort"
	"time"
)

// Two things keep a node's answer cache from starting cold.
//
// 1. A pool that is rebuilt because its servers changed (one added, paused, resumed or removed) takes over the old pool's
//    cache when the cache settings are the same.  The cached answers say nothing about which server will be asked next, so
//    they stay valid.  Switching the cache off and on, or changing its size, TTL limit or the client-subnet settings, still
//    starts it empty.
// 2. A node that has just started asks a cluster member for the most recently used entries of each gateway's cache, with
//    the age they have there, so their TTLs go on counting down.  It is one request per gateway at start-up, in the
//    background, and nothing is replicated afterwards.  A node with no answer from anyone starts cold, as before.

const (
	CacheWarmEntries = 20000   // the most entries one warm start takes
	CacheWarmBytes   = 3 << 20 // and the most message bytes (base64 makes it a little over 4 MB, under the 5 MB request limit)
	CacheWarmMinLeft = 5 * time.Second
)

// cacheFingerprint says which cache settings an entry's key and TTL depend on.  Two caches with the same fingerprint
// hold interchangeable entries.
func CacheFingerprint(c DNSConfig) string {
	return fmt.Sprintf("on=%t entries=%d maxttl=%d ecs=%t/%d/%d", c.Cache, c.CacheEntries, c.CacheMaxTTL, c.ECS, c.ECSPrefix4, c.ECSPrefix6)
}

// cacheCarries reports whether a pool built from nu can use the cache of a pool built from old.
func cacheCarries(old, nu DNSConfig) bool {
	return old.Cache && nu.Cache && CacheFingerprint(old) == CacheFingerprint(nu)
}

type cacheWireEntry struct {
	Key string `json:"k"`
	Msg []byte `json:"m"`
	Age int64  `json:"a"` // milliseconds since it was stored
}

type CacheWire struct {
	Print   string           `json:"print"`
	Entries []cacheWireEntry `json:"entries"`
}

type CacheAsk struct {
	Group int `json:"group"`
}

// export lists up to maxN entries, the most recently used first, that have at least minLeft to live, within maxBytes.
func (c *RespCache) Export(maxN, maxBytes int, minLeft time.Duration) []cacheWireEntry {
	type cand struct {
		w    cacheWireEntry
		rank int // position in its shard's LRU order: 0 is the most recently used
	}
	var all []cand
	now := c.now()
	for _, sh := range c.shards {
		sh.mu.Lock()
		rank := 0
		for el := sh.lru.Front(); el != nil && rank < maxN/len(c.shards)+16; el = el.Next() {
			e := el.Value.(*cacheEntry)
			age := now.Sub(e.at)
			rank++
			if e.fail || age < 0 || e.life-age < minLeft { // a remembered failure stays on this node
				continue
			}
			all = append(all, cand{cacheWireEntry{Key: e.key, Msg: e.msg, Age: age.Milliseconds()}, rank})
		}
		sh.mu.Unlock()
	}
	// the shards each have their own order: interleave them by rank
	sort.SliceStable(all, func(i, j int) bool { return all[i].rank < all[j].rank })
	var out []cacheWireEntry
	size := 0
	for _, a := range all {
		if len(out) >= maxN || size+len(a.w.Msg)+len(a.w.Key) > maxBytes {
			break
		}
		size += len(a.w.Msg) + len(a.w.Key)
		out = append(out, a.w)
	}
	return out
}

// load takes entries from another node and returns how many were kept.
func (c *RespCache) Load(ents []cacheWireEntry) int {
	n := 0
	for _, e := range ents {
		if e.Key == "" || len(e.Key) > 1024 || len(e.Msg) < 12 || len(e.Msg) > 65535 {
			continue
		}
		if c.store(e.Key, e.Msg, time.Duration(e.Age)*time.Millisecond, true) {
			n++
		}
	}
	return n
}
