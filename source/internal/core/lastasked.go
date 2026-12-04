package core

import (
	"net/netip"
	"sync/atomic"
	"time"
)

// Who last asked for each cached answer, shown when an answer is opened (Operate ▸ DNS Cache, --cache-show).  Only the
// latest client of an entry is kept, in memory: it is not saved, not handed to another node, and goes with the entry.
// A refresh in the background, or an Add on top, carries it over (cache.go, store).
//
// It is on the path of every hit, so a very busy entry is written at most once per askedEvery: the client named is the
// one that asked at that moment, to within that time.

const askedEvery = 100 * time.Millisecond

type cacheAsker struct {
	addr netip.Addr
	at   atomic.Int64 // c.now() in nanoseconds
}

// asked notes that client got (or caused) this entry at now.  An invalid address (the daemon's own work) is not noted.
func (e *cacheEntry) asked(client netip.Addr, now int64) {
	if !client.IsValid() {
		return
	}
	if a := e.asker.Load(); a != nil {
		if now-a.at.Load() < int64(askedEvery) {
			return
		}
		if a.addr == client { // the same client again: nothing to allocate
			a.at.Store(now)
			return
		}
	}
	a := &cacheAsker{addr: client}
	a.at.Store(now)
	e.asker.Store(a)
}

// noteAsked is asked for the entry stored under key, if there is one: for a client that got its answer some other way
// than a lookup (the query that filled the entry).
func (c *RespCache) noteAsked(key string, client netip.Addr) {
	sh := c.shardFor(key)
	sh.mu.RLock()
	e := sh.m[key]
	sh.mu.RUnlock()
	if e != nil {
		e.asked(client, c.now().UnixNano())
	}
}

// NameFor is the name of a client address: the one given by hand, or else what reverse DNS says.  An address not looked
// up yet is waited for, at most wait.
func (s *QStats) NameFor(ip string, wait time.Duration) string {
	known := func() (string, bool) {
		s.rmu.Lock()
		defer s.rmu.Unlock()
		if n := s.names[ip]; n != "" {
			return n, true
		}
		if e, ok := s.rdns[ip]; ok {
			if len(e.names) > 0 {
				return e.names[0], true
			}
			return "", time.Since(e.at) < qsRDNSNegTTL
		}
		return "", false
	}
	if n, ok := known(); ok {
		return n
	}
	s.rmu.Lock()
	busy := s.rwork[ip]
	s.rwork[ip] = true
	s.rmu.Unlock()
	if !busy {
		done := make(chan struct{})
		go func() { s.lookup(ip); close(done) }()
		select {
		case <-done:
		case <-time.After(wait):
		}
	}
	n, _ := known()
	return n
}
