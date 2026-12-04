package core

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/netip"
	"strconv"
	"strings"
	"time"
)

// Putting an answer into the cache by hand (Operate ▸ DNS Cache ▸ Add, --cache-add).  The node asks its servers for
// the name and type and keeps the answer under a key of its own, flagged "added", with no client network, transport or
// UDP size in it.  A client that has no cached answer of its own is served from it, whatever its network and however it
// asks, as long as the answer is a right one for its query:
//   - not with the DO or CD bit: the answer was fetched without DNSSEC records and with checking on;
//   - not without RD;
//   - not over UDP when it is bigger than the client takes (the query then goes the usual way).
// A client's policy row or block list comes first, as always.  It expires like any other answer.

const cacheAdded = 64 // the flag bit of a key made by CacheAdd (bits 0 to 5 are RD, AD, CD, DO, EDNS, TCP)

const addedSuffix = "|64|0|"

func addedKey(dst []byte, qi *qinfo, qclass uint16) []byte {
	if qi.n == 0 {
		dst = append(dst, '.')
	} else {
		dst = append(dst, qi.buf[:qi.n]...)
	}
	dst = append(dst, '|')
	dst = strconv.AppendInt(dst, int64(qi.qtype), 10)
	dst = append(dst, '|')
	dst = strconv.AppendInt(dst, int64(qclass), 10)
	return append(dst, addedSuffix...)
}

// getAdded answers a cacheable query (one keyBytes accepted) that missed under its own key from an added answer, or
// returns nil.  It costs one flag test on a cache nothing was ever added to.
func (c *RespCache) getAdded(q []byte, qi *qinfo, tcp bool, client netip.Addr) []byte {
	if !c.added.Load() || q[2]&0x01 == 0 || q[3]&0x10 != 0 { // RD clear, or CD set
		return nil
	}
	opt, hasOPT := queryOPT(q)
	if hasOPT && binary.BigEndian.Uint32(q[opt.rdataOff-6:])&0x8000 != 0 { // DO
		return nil
	}
	qEnd := qi.nameEnd + 4
	var kb [320]byte
	k := addedKey(kb[:0], qi, binary.BigEndian.Uint16(q[qEnd-2:]))
	out, _ := c.lookup(c.shardForBytes(k), "", k, q, qEnd, false, netip.Addr{})
	if out == nil {
		return nil
	}
	if q[3]&0x20 == 0 { // a client that did not ask for AD is not told it (RFC 6840)
		out[3] &^= 0x20
	}
	if !hasOPT { // no EDNS in the query: none in the answer
		if rrs, _, ok := recordsAfterQuestion(out); ok && len(rrs) > 0 {
			if last := rrs[len(rrs)-1]; last.typ == typeOPT && last.end == len(out) {
				out = out[:last.rdataOff-11] // root name, type, class, TTL, length
				binary.BigEndian.PutUint16(out[10:], binary.BigEndian.Uint16(out[10:])-1)
			}
		}
	}
	if !tcp {
		if limit, _, _ := clientUDPLimit(q); len(out) > limit {
			return nil
		}
	}
	c.noteAsked(string(k), client)
	return out
}

// dropFailures forgets the remembered failures of one name and type: an answer just added must not hide behind them.
func (c *RespCache) dropFailures(name string, qtype uint16) {
	prefix := name + "|" + strconv.Itoa(int(qtype)) + "|"
	for _, sh := range c.shards {
		sh.mu.Lock()
		for k, e := range sh.m {
			if e.fail && strings.HasPrefix(k, prefix) {
				sh.drop(e)
			}
		}
		sh.mu.Unlock()
	}
}

// keyBase is the name part of a key as it stands in it ("." for the root).
func keyBase(key string) string {
	if n := keyName(key); n != "" {
		return n
	}
	return "."
}

// CacheAdded says what an Add put into the cache.
type CacheAdded struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	Rcode   string `json:"rcode"`
	Records int    `json:"records"` // in the answer section
	Expires int    `json:"expires"`
}

// CacheQuestion checks the name and type of an Add.
func CacheQuestion(name, typ string) (string, uint16, error) {
	n := "."
	if strings.TrimSpace(name) != "." {
		var err error
		if n, err = CacheFlushName(name); err != nil {
			return "", 0, err
		}
	}
	qt, err := parseQType(typ)
	if err != nil {
		return "", 0, err
	}
	switch qt {
	case 0, typeOPT, typeTKEY, typeTSIG, 251, 252, 255:
		return "", 0, fmt.Errorf("an answer of type %s is not cached by hand", strings.ToUpper(typ))
	}
	return n, qt, nil
}

// CacheAdd asks the pool's servers for name and type and puts the answer into the pool's cache.
func (p *Pool) CacheAdd(ctx context.Context, name, typ string) (CacheAdded, error) {
	out := CacheAdded{}
	c := p.Cache
	if c == nil {
		return out, errors.New("this node keeps no answer cache for that pool")
	}
	name, qt, err := CacheQuestion(name, typ)
	if err != nil {
		return out, err
	}
	out.Name, out.Type = name, qtypeName(qt)
	q := make([]byte, 12, 300)
	binary.BigEndian.PutUint16(q, uint16(rand.Uint32()))
	q[2], q[3] = 0x01, 0x20               // RD, AD
	binary.BigEndian.PutUint16(q[4:], 1)  // one question
	binary.BigEndian.PutUint16(q[10:], 1) // and the OPT record
	if name != "." {
		for _, l := range strings.Split(name, ".") {
			q = append(append(q, byte(len(l))), l...)
		}
	}
	q = append(q, 0, byte(qt>>8), byte(qt), 0, 1)
	size := p.Cfg.MaxUDP()
	q = append(q, 0, 0, typeOPT, byte(size>>8), byte(size), 0, 0, 0, 0, 0, 0)

	var qi qinfo
	parseQuestion(q, &qi)
	if !qi.ok {
		return out, fmt.Errorf("%q is not a host name", name)
	}
	// a row that answers this name for everybody would hide the entry: say so instead of adding it
	if r := p.lookup(netip.IPv4Unspecified(), &qi); r != nil && r.action != polPool {
		return out, fmt.Errorf("%s is answered by a policy rule or a block list, not from the cache", name)
	}
	resp, err := p.forward(ctx, q, false, netip.Addr{}, false)
	if h, ok := parseHeader(resp); err == nil && ok && h.tc {
		resp, err = p.forward(ctx, q, true, netip.Addr{}, false)
	}
	if err != nil {
		return out, fmt.Errorf("no answer for %s %s: %w", name, out.Type, err)
	}
	h, ok := parseHeader(resp)
	if !ok {
		return out, fmt.Errorf("no usable answer for %s %s", name, out.Type)
	}
	out.Rcode = strings.ToUpper(rcodeName(h.rcode))
	if e, ok := QuestionEnd(resp); !ok || e != qi.nameEnd+4 || !strings.EqualFold(string(resp[12:e]), string(q[12:e])) {
		return out, fmt.Errorf("the answer for %s %s is for another question", name, out.Type)
	}
	key := string(addedKey(nil, &qi, 1))
	if !c.store(key, resp, 0, false) {
		return out, fmt.Errorf("%s %s: the %s answer cannot be cached", name, out.Type, out.Rcode)
	}
	c.dropFailures(keyBase(key), qt)
	out.Records = h.ancount
	if d, ok := c.Detail(cacheEnc(key)); ok {
		out.Expires = d.Expires
	}
	return out, nil
}

// ErrNoCachePool: this node does not serve that pool, or serves it without a cache.  An Add on every node passes such
// a node over.
var ErrNoCachePool = errors.New("this node keeps no answer cache for that pool")

// CacheAdd puts an answer into the cache of one pool of this node (0: the shared pool).
func (s *Supervisor) CacheAdd(pool int, name, typ string) (CacheAdded, error) {
	for _, pi := range s.PoolList() {
		if pi.Key == pool && pi.Pool != nil && pi.Pool.Cache != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			return pi.Pool.CacheAdd(ctx, name, typ)
		}
	}
	return CacheAdded{}, ErrNoCachePool
}
