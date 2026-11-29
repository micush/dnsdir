package core

import (
	"encoding/binary"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"
)

// Amplification protection for a resolver that answers the public internet.  A UDP query's source address can be
// forged, so whoever forges a victim's address makes the resolver send its answers there: the bigger the answer
// compared with the query, the more traffic the attacker gets for free.  Four settings of the dns block (Settings ▸
// DNS ▸ Clients ▸ Amplification Protection) keep that small:
//
//	any_action         ANY queries (RFC 8482): hinfo (default), truncate, refused or full
//	max_udp_size       the largest UDP answer (default 1232): the client's EDNS size is lowered to it before the
//	                   query goes upstream, and a larger answer is replaced by an empty one with the TC bit
//	client_byte_rate   bytes a second of UDP answers one client network (IPv4 /24, IPv6 /56) may get
//	client_byte_burst  how many bytes at once (0 = twice the rate, at least one answer of max_udp_size)
//	udp_global_qps     UDP queries a second this gateway answers on this node, from all clients together
//	udp_global_bytes   bytes a second of UDP answers, all clients together
//	udp_global_action  over a global cap: truncate (default) or drop
//
// TCP, DNS over TLS and DNS over HTTPS are never limited by these: their source addresses are real.  The node itself
// (loopback, or the gateway's own address) is never limited either.

const (
	AnyHINFO    = "hinfo"
	AnyTruncate = "truncate"
	AnyRefused  = "refused"
	AnyFull     = "full"

	DefaultMaxUDPSize = 1232 // the DNS Flag Day 2020 size: fits one unfragmented packet on practically every path
	MinUDPSize        = 512  // RFC 1035: what every client takes, and what one without EDNS gets

	typeHINFO   = 13
	anyHINFOTTL = 3600
	byteKey4    = 24 // a client network for the byte rate: an IPv4 /24 ...
	byteKey6    = 56 // ... or an IPv6 /56, as response rate limiting counts them
)

// MaxUDP is the largest UDP answer this pool sends.
func (c *DNSConfig) MaxUDP() int {
	if c.MaxUDPSize > 0 {
		return c.MaxUDPSize
	}
	return DefaultMaxUDPSize
}

// ── EDNS helpers ────────────────────────────────────────────────────────────

// queryOPT finds the query's OPT record when it is the only record after the question (the usual case; a
// TSIG-signed query has more and is left alone).
func queryOPT(q []byte) (dnsRR, bool) {
	if len(q) < 12 || binary.BigEndian.Uint16(q[2:])&0x8000 != 0 {
		return dnsRR{}, false
	}
	rrs, addStart, ok := recordsAfterQuestion(q)
	if !ok || len(rrs) != addStart+1 || addStart != 0 || rrs[0].typ != typeOPT || rrs[0].rdataOff < 8 {
		return dnsRR{}, false
	}
	return rrs[0], true
}

// clientUDPLimit is the size the client said it takes: its EDNS UDP size (never below 512), or 512 without EDNS.
func clientUDPLimit(q []byte) (limit int, opt dnsRR, hasOPT bool) {
	opt, hasOPT = queryOPT(q)
	if !hasOPT {
		return MinUDPSize, opt, false
	}
	limit = int(opt.class)
	if limit < MinUDPSize {
		limit = MinUDPSize
	}
	return limit, opt, true
}

// clampQueryUDPSize lowers the EDNS UDP size of q to max, in place, so the upstream server truncates an answer that
// would be bigger (the client then asks again over TCP) instead of handing back one the proxy cannot send.
func clampQueryUDPSize(q []byte, maxSz int) {
	opt, ok := queryOPT(q)
	if !ok || int(opt.class) <= maxSz {
		return
	}
	binary.BigEndian.PutUint16(q[opt.rdataOff-8:], uint16(maxSz))
}

// appendOPT adds an empty OPT record with the given UDP size and DO bit, and counts it in ARCOUNT.
func appendOPT(b []byte, size int, do bool) []byte {
	flags := byte(0)
	if do {
		flags = 0x80
	}
	b = append(b, 0, 0, typeOPT, byte(size>>8), byte(size), 0, 0, flags, 0, 0, 0)
	binary.BigEndian.PutUint16(b[10:], binary.BigEndian.Uint16(b[10:])+1)
	return b
}

// echoOPT adds an OPT record to resp when the query had one (an EDNS client expects one back).
func echoOPT(resp, query []byte, size int) []byte {
	if len(resp) < 12 {
		return resp
	}
	if opt, ok := queryOPT(query); ok {
		resp = appendOPT(resp, size, query[opt.rdataOff-4]&0x80 != 0)
	}
	return resp
}

// truncatedResponse is an empty answer with the TC bit: a real client asks again over TCP, a forged source gets
// nothing bigger than its own query.
func truncatedResponse(query []byte, rcode int, size int) []byte {
	r := ErrorResponse(query, rcode)
	if len(r) < 12 {
		return r
	}
	r[2] |= 0x02
	return echoOPT(r, query, size)
}

// hinfoResponse is RFC 8482's answer to ANY: one HINFO record, CPU "RFC8482", OS empty.
func hinfoResponse(query []byte, size int) []byte {
	r := ErrorResponse(query, rcodeNoError)
	if len(r) < 12 || binary.BigEndian.Uint16(r[4:]) != 1 {
		return r
	}
	r = append(r, 0xC0, 0x0C, 0, typeHINFO, 0, 1)
	r = binary.BigEndian.AppendUint32(r, anyHINFOTTL)
	r = append(r, 0, 9, 7, 'R', 'F', 'C', '8', '4', '8', '2', 0)
	binary.BigEndian.PutUint16(r[6:], 1)
	return echoOPT(r, query, size)
}

// ── ANY ─────────────────────────────────────────────────────────────────────

// anyAnswer is the answer to an ANY query as any_action says, or nil when it is to be resolved like any other.
func (p *Pool) anyAnswer(query []byte, qi *qinfo, tcp bool) []byte {
	if !qi.ok || qi.qtype != dnsTypeANY {
		return nil
	}
	var r []byte
	switch p.Cfg.AnyAction {
	case AnyFull:
		return nil
	case AnyTruncate:
		if tcp {
			return nil // the full answer, over a transport whose source address is real
		}
		r = truncatedResponse(query, rcodeNoError, p.Cfg.MaxUDP())
	case AnyRefused:
		r = ErrorResponse(query, rcodeRefused)
	default:
		r = hinfoResponse(query, p.Cfg.MaxUDP())
	}
	p.AnyAnswered.Add(1)
	return r
}

// ── per-client byte rate ────────────────────────────────────────────────────

type byteLimits struct {
	rate, burst float64
	exempt      []netip.Prefix
	shards      [limShards]limShard
}

// newByteLimits is nil when client_byte_rate is 0.
func newByteLimits(c DNSConfig) *byteLimits {
	if c.ClientByteRate <= 0 {
		return nil
	}
	l := &byteLimits{rate: float64(c.ClientByteRate), burst: float64(c.ClientByteBurst)}
	if l.burst <= 0 {
		l.burst = 2 * l.rate
		if m := float64(c.MaxUDP()); l.burst < m {
			l.burst = m
		}
	}
	l.exempt, _ = parseClientNets(c.ClientExempt) // validated when the config was loaded
	for i := range l.shards {
		l.shards[i].m = map[netip.Addr]*bucket{}
	}
	return l
}

// byteKey is the network a client's bytes are counted for.
func byteKey(a netip.Addr) netip.Addr {
	bits := byteKey4
	if a.Is6() {
		bits = byteKey6
	}
	p, _ := a.Prefix(bits)
	return p.Addr()
}

// allow takes n bytes from the client network's bucket; false when there are not that many.
func (l *byteLimits) allow(client netip.Addr, n int, now time.Time) bool {
	if l == nil || !client.IsValid() || inNets(l.exempt, client) {
		return true
	}
	key := byteKey(client)
	sh := &l.shards[shardOf(key)]
	sh.mu.Lock()
	defer sh.mu.Unlock()
	b := sh.m[key]
	if b == nil {
		if len(sh.m) >= limShardMax {
			makeRoom(sh, now)
		}
		b = &bucket{tokens: l.burst, last: now, rate: l.rate, burst: l.burst}
		sh.m[key] = b
	} else {
		b.tokens += now.Sub(b.last).Seconds() * l.rate
		if b.tokens > l.burst {
			b.tokens = l.burst
		}
		b.last = now
	}
	if b.tokens >= float64(n) {
		b.tokens -= float64(n)
		return true
	}
	return false
}

// ── global ceiling ──────────────────────────────────────────────────────────

// globalCeiling counts every UDP query and answer byte of one pool on this node in one-second windows.  It does not
// remember clients, so a flood from forged random addresses (which the per-client limits see as millions of new
// clients, each with a full burst) is held to the cap all the same.
type globalCeiling struct {
	qps, bps int64
	drop     bool
	sec      atomic.Int64
	n, b     atomic.Int64
}

func newGlobalCeiling(c DNSConfig) *globalCeiling {
	if c.UDPGlobalQPS <= 0 && c.UDPGlobalBytes <= 0 {
		return nil
	}
	return &globalCeiling{qps: int64(c.UDPGlobalQPS), bps: int64(c.UDPGlobalBytes), drop: c.UDPGlobalAction == ActDrop}
}

func (g *globalCeiling) roll(now time.Time) {
	s := now.Unix()
	if old := g.sec.Load(); old != s && g.sec.CompareAndSwap(old, s) {
		g.n.Store(0)
		g.b.Store(0)
	}
}

// admitQuery counts one query; false when this second's query cap is used up.
func (g *globalCeiling) admitQuery(now time.Time) bool {
	if g == nil || g.qps <= 0 {
		return true
	}
	g.roll(now)
	return g.n.Add(1) <= g.qps
}

// admitBytes counts an answer of n bytes; false (and nothing counted) when it would go over this second's byte cap.
func (g *globalCeiling) admitBytes(n int, now time.Time) bool {
	if g == nil || g.bps <= 0 {
		return true
	}
	g.roll(now)
	if g.b.Add(int64(n)) > g.bps {
		g.b.Add(-int64(n))
		return false
	}
	return true
}

// ── the UDP path ────────────────────────────────────────────────────────────

// guardLog logs the first answer a guard held back at once, then at most one line a minute.
type guardLog struct {
	mu      sync.Mutex
	last    time.Time
	pending int
	who     netip.Addr
	why     string
}

func (g *guardLog) note(who netip.Addr, why string, now time.Time) {
	g.mu.Lock()
	g.pending++
	g.who, g.why = who, why
	if !g.last.IsZero() && now.Sub(g.last) < limLogInterval {
		g.mu.Unlock()
		return
	}
	n, w, y := g.pending, g.who, g.why
	g.pending, g.last = 0, now
	g.mu.Unlock()
	Warnf("dns: %d UDP answer%s held back (latest: %s, to %s); further ones are counted and logged at most once a minute", n, map[bool]string{true: "", false: "s"}[n == 1], y, w)
}

// udpExempt: the node itself is never limited.
func udpExempt(client, self netip.Addr) bool {
	client = client.Unmap()
	return !client.IsValid() || client.IsLoopback() || client.IsUnspecified() || client == self
}

// udpAdmit is the global query cap, applied before the query is worked on: ok false means answer with resp (nil:
// send nothing) and do nothing else.
func (p *Pool) udpAdmit(query []byte, client, self netip.Addr) (resp []byte, ok bool) {
	if p.gcap == nil || udpExempt(client, self) {
		return nil, true
	}
	now := time.Now()
	if p.gcap.admitQuery(now) {
		return nil, true
	}
	p.GlobalLimited.Add(1)
	p.glog.note(client.Unmap(), "over udp_global_qps", now)
	if p.gcap.drop {
		return nil, false
	}
	return truncatedResponse(query, rcodeNoError, p.Cfg.MaxUDP()), false
}

// udpGuard fits an answer to the UDP size the client and max_udp_size allow, then applies the global byte cap and the
// client network's byte rate.  nil means send nothing.
func (p *Pool) udpGuard(query, resp []byte, client, self netip.Addr) []byte {
	if resp == nil {
		return nil
	}
	maxSz := p.Cfg.MaxUDP()
	lim, _, _ := clientUDPLimit(query)
	if lim > maxSz {
		lim = maxSz
	}
	if len(resp) > lim {
		rc := rcodeNoError
		if len(resp) >= 4 {
			rc = int(resp[3] & 0x0F)
		}
		resp = truncatedResponse(query, rc, maxSz)
		p.UDPTruncated.Add(1)
	}
	if udpExempt(client, self) || (p.gcap == nil && p.blim == nil) {
		return resp
	}
	client = client.Unmap()
	now := time.Now()
	if !p.gcap.admitBytes(len(resp), now) {
		p.GlobalLimited.Add(1)
		p.glog.note(client, "over udp_global_bytes", now)
		if p.gcap.drop {
			return nil
		}
		return truncatedResponse(query, rcodeNoError, maxSz)
	}
	if !p.blim.allow(client, len(resp), now) {
		p.ByteLimited.Add(1)
		p.glog.note(client, "over client_byte_rate", now)
		switch p.Cfg.ClientAction {
		case actTruncate:
			return truncatedResponse(query, rcodeNoError, maxSz)
		case actRefused:
			return ErrorResponse(query, rcodeRefused)
		}
		return nil
	}
	return resp
}
