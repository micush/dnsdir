package core

import (
	"net/netip"
	"strings"
	"sync"
	"time"
)

// SourceList answers whether an address is on an access list whose entries are addresses, networks and host names.  The names
// are looked up again after a minute, in the background: a caller never waits for that, only the first one after a change does.
type SourceList struct {
	mu   sync.Mutex
	key  string
	set  bool
	at   time.Time
	busy bool
	nets []netip.Prefix
}

const sourceListFor = time.Minute

// Has says whether from is on list.  An empty list has nobody.
func (l *SourceList) Has(list []string, from netip.Addr) bool {
	if len(list) == 0 || !from.IsValid() {
		return false
	}
	key := strings.Join(list, ",")
	l.mu.Lock()
	switch {
	case !l.set || l.key != key:
		l.nets, l.key, l.set, l.at = expandACL(list), key, true, time.Now()
	case !l.busy && time.Since(l.at) >= sourceListFor:
		l.busy = true
		go func(list []string) {
			n := expandACL(list)
			l.mu.Lock()
			if l.key == key {
				l.nets, l.at = n, time.Now()
			}
			l.busy = false
			l.mu.Unlock()
		}(append([]string(nil), list...))
	}
	nets := l.nets
	l.mu.Unlock()
	return inNets(nets, from.Unmap().WithZone(""))
}
