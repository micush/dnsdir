package core

import (
	"bytes"
	"context"
	"encoding/binary"
	"testing"
	"time"
)

func guardPool(f func(*DNSConfig)) *Pool {
	return NewPool(limCfg(f))
}

// a fake answer of n bytes to q: q's header and question, QR set, padded with zeros (never parsed)
func bigAnswer(q []byte, n int) []byte {
	r := append([]byte(nil), q...)
	r[2] |= 0x80
	for len(r) < n {
		r = append(r, 0)
	}
	return r
}

func TestAnyActionHINFOIsRFC8482(t *testing.T) {
	p := guardPool(func(*DNSConfig) {})
	if p.Cfg.AnyAction != "" {
		t.Fatalf("hinfo is the default and is kept empty, got %q", p.Cfg.AnyAction)
	}
	for _, mut := range []func([]byte) []byte{nil, withOPT(4096, true)} {
		q := cacheQuery("example.com", dnsTypeANY, mut)
		var qi qinfo
		parseQuestion(q, &qi)
		for _, tcp := range []bool{false, true} {
			r := p.anyAnswer(q, &qi, tcp)
			h, ok := parseHeader(r)
			if !ok || !h.qr || h.tc || h.rcode != rcodeNoError || h.ancount != 1 || h.id != 0x1111 {
				t.Fatalf("tcp=%v: %+v", tcp, h)
			}
			rrs, addStart, ok := recordsAfterQuestion(r)
			if !ok || addStart != 1 || rrs[0].typ != typeHINFO || !bytes.Equal(r[rrs[0].rdataOff:rrs[0].end], []byte("\x07RFC8482\x00")) {
				t.Fatalf("tcp=%v: not one HINFO RFC8482 record: %x", tcp, r)
			}
			if mut != nil && (len(rrs) != 2 || rrs[1].typ != typeOPT || rrs[1].class != DefaultMaxUDPSize || r[rrs[1].rdataOff-4]&0x80 == 0) {
				t.Fatalf("an EDNS query gets an OPT back with the capped size and its DO bit: %x", r)
			}
			if mut == nil && len(rrs) != 1 {
				t.Fatal("no OPT for a client without EDNS")
			}
		}
	}
	// any other type is resolved as usual
	q := cacheQuery("example.com", 1, nil)
	var qi qinfo
	parseQuestion(q, &qi)
	if p.anyAnswer(q, &qi, false) != nil {
		t.Fatal("A must not be touched")
	}
	if p.AnyAnswered.Load() != 4 {
		t.Fatalf("counted %d", p.AnyAnswered.Load())
	}
}

func TestAnyActionOthers(t *testing.T) {
	q := cacheQuery("example.com", dnsTypeANY, nil)
	var qi qinfo
	parseQuestion(q, &qi)
	tr := guardPool(func(d *DNSConfig) { d.AnyAction = AnyTruncate })
	if h, _ := parseHeader(tr.anyAnswer(q, &qi, false)); !h.tc || h.ancount != 0 {
		t.Fatalf("truncate over UDP: %+v", h)
	}
	if tr.anyAnswer(q, &qi, true) != nil {
		t.Fatal("truncate: over TCP the query is resolved in full")
	}
	rf := guardPool(func(d *DNSConfig) { d.AnyAction = AnyRefused })
	if h, _ := parseHeader(rf.anyAnswer(q, &qi, true)); h.rcode != rcodeRefused {
		t.Fatalf("refused: %+v", h)
	}
	if guardPool(func(d *DNSConfig) { d.AnyAction = AnyFull }).anyAnswer(q, &qi, false) != nil {
		t.Fatal("full: resolved like any other type")
	}
}

// through the frontend: with the default an ANY query never reaches the upstream server; with full it does
func TestFrontendAnyNeverGoesUpstream(t *testing.T) {
	up := newFakeDNS(t)
	cfg := testDNSCfg(up.addr)
	p := NewPool(cfg)
	p.ProbeNow(context.Background())
	fe := NewDNSFrontend(mustAddr("127.0.0.2"), 0, func() *Pool { return p })
	fe.ctx, fe.cancel = context.WithCancel(context.Background())
	t.Cleanup(fe.cancel)
	before := up.hits.Load()
	r := fe.resolve(cacheQuery("x.example", dnsTypeANY, nil), false, mustAddr("192.0.2.1"))
	if h, _ := parseHeader(r); h.ancount != 1 || up.hits.Load() != before {
		t.Fatalf("hinfo: %+v, upstream asked %d times", h, up.hits.Load()-before)
	}
	cfg.AnyAction = AnyFull
	p2 := NewPool(cfg)
	p2.ProbeNow(context.Background())
	fe2 := NewDNSFrontend(mustAddr("127.0.0.2"), 0, func() *Pool { return p2 })
	fe2.ctx, fe2.cancel = context.WithCancel(context.Background())
	t.Cleanup(fe2.cancel)
	before = up.hits.Load()
	fe2.resolve(cacheQuery("y.example", dnsTypeANY, nil), false, mustAddr("192.0.2.1"))
	if up.hits.Load() == before {
		t.Fatal("full: the query must go upstream")
	}
}

func TestClampQueryUDPSize(t *testing.T) {
	q := cacheQuery("example.com", 1, withOPT(4096, false))
	clampQueryUDPSize(q, 1232)
	if l, _, ok := clientUDPLimit(q); !ok || l != 1232 {
		t.Fatalf("4096 must become 1232, got %d", l)
	}
	q = cacheQuery("example.com", 1, withOPT(800, false))
	clampQueryUDPSize(q, 1232)
	if l, _, _ := clientUDPLimit(q); l != 800 {
		t.Fatal("a smaller size is kept")
	}
	q = cacheQuery("example.com", 1, withOPT(100, false))
	if l, _, _ := clientUDPLimit(q); l != 512 {
		t.Fatal("below 512 counts as 512")
	}
	q = cacheQuery("example.com", 1, nil)
	orig := append([]byte(nil), q...)
	clampQueryUDPSize(q, 1232)
	if !bytes.Equal(q, orig) {
		t.Fatal("a query without EDNS is not changed")
	}
	// a query with more than an OPT after the question (a TSIG, say) is left alone
	q = cacheQuery("example.com", 1, withOPT(4096, false))
	q = append(q, 0, 0, 250, 0, 255, 0, 0, 0, 0, 0, 0)
	binary.BigEndian.PutUint16(q[10:], 2)
	orig = append([]byte(nil), q...)
	clampQueryUDPSize(q, 1232)
	if !bytes.Equal(q, orig) {
		t.Fatal("a signed query must not be changed")
	}
}

func TestUDPGuardFitsTheSize(t *testing.T) {
	p := guardPool(func(*DNSConfig) {})
	cl, self := mustAddr("192.0.2.9"), mustAddr("127.0.0.2")
	noEDNS := cacheQuery("example.com", 1, nil)
	if r := p.udpGuard(noEDNS, bigAnswer(noEDNS, 512), cl, self); len(r) != 512 {
		t.Fatal("512 fits a client without EDNS")
	}
	r := p.udpGuard(noEDNS, bigAnswer(noEDNS, 600), cl, self)
	if h, _ := parseHeader(r); !h.tc || len(r) > 512 {
		t.Fatalf("600 bytes to a client without EDNS must go out truncated: %+v len %d", h, len(r))
	}
	edns := cacheQuery("example.com", 1, withOPT(4096, false))
	if r := p.udpGuard(edns, bigAnswer(edns, 1232), cl, self); len(r) != 1232 {
		t.Fatal("1232 fits")
	}
	r = p.udpGuard(edns, bigAnswer(edns, 3000), cl, self)
	if h, _ := parseHeader(r); !h.tc || len(r) > 100 {
		t.Fatalf("3000 bytes over the 1232 cap: %+v len %d", h, len(r))
	}
	// a SERVFAIL keeps its rcode when truncated
	sf := bigAnswer(edns, 3000)
	sf[3] = (sf[3] &^ 0x0F) | RcodeServFail
	if h, _ := parseHeader(p.udpGuard(edns, sf, cl, self)); h.rcode != RcodeServFail || !h.tc {
		t.Fatalf("rcode lost: %+v", h)
	}
	big := guardPool(func(d *DNSConfig) { d.MaxUDPSize = 4096 })
	if r := big.udpGuard(edns, bigAnswer(edns, 3000), cl, self); len(r) != 3000 {
		t.Fatal("max_udp_size 4096 lets 3000 bytes through to a client that takes 4096")
	}
	if p.UDPTruncated.Load() != 3 {
		t.Fatalf("truncated count %d", p.UDPTruncated.Load())
	}
}

func TestByteRatePerNetwork(t *testing.T) {
	p := guardPool(func(d *DNSConfig) {
		d.ClientByteRate = 1000
		d.ClientByteBurst = 3000
		d.ClientAction = actTruncate
		d.ClientExempt = []string{"198.51.100.0/24"}
	})
	q := cacheQuery("example.com", 1, withOPT(1232, false))
	a := bigAnswer(q, 1000)
	self := mustAddr("127.0.0.2")
	for i := 0; i < 3; i++ {
		if r := p.udpGuard(q, a, mustAddr("192.0.2.1"), self); len(r) != 1000 {
			t.Fatalf("answer %d inside the burst", i)
		}
	}
	// another address of the same /24 shares the bucket
	if h, _ := parseHeader(p.udpGuard(q, a, mustAddr("192.0.2.200"), self)); !h.tc {
		t.Fatal("the /24 is over its bytes: truncate")
	}
	if r := p.udpGuard(q, a, mustAddr("192.0.3.1"), self); len(r) != 1000 {
		t.Fatal("another /24 has its own bucket")
	}
	for i := 0; i < 10; i++ {
		if r := p.udpGuard(q, a, mustAddr("198.51.100.7"), self); len(r) != 1000 {
			t.Fatal("client_exempt is never byte limited")
		}
		if r := p.udpGuard(q, a, mustAddr("127.0.0.1"), self); len(r) != 1000 {
			t.Fatal("loopback is never byte limited")
		}
		if r := p.udpGuard(q, a, self, self); len(r) != 1000 {
			t.Fatal("the gateway's own address is never byte limited")
		}
	}
	if p.ByteLimited.Load() != 1 {
		t.Fatalf("byte limited %d", p.ByteLimited.Load())
	}
	// refill: 1000 bytes a second
	l := p.blim
	t0 := time.Now().Add(time.Hour)
	c := mustAddr("203.0.113.5")
	if !l.allow(c, 3000, t0) || l.allow(c, 1, t0) || !l.allow(c, 1500, t0.Add(1500*time.Millisecond)) {
		t.Fatal("burst, then 1000 bytes a second")
	}
	// IPv6: a /56
	if !l.allow(mustAddr("2001:db8:0:100::1"), 3000, t0) || l.allow(mustAddr("2001:db8:0:1ff::9"), 1, t0) || !l.allow(mustAddr("2001:db8:0:200::1"), 1, t0) {
		t.Fatal("IPv6 clients are counted per /56")
	}
	// drop (the default action) sends nothing
	d := guardPool(func(d *DNSConfig) { d.ClientByteRate = 512; d.ClientByteBurst = 600 })
	cl := mustAddr("192.0.2.1")
	if d.udpGuard(q, bigAnswer(q, 600), cl, self) == nil || d.udpGuard(q, bigAnswer(q, 600), cl, self) != nil {
		t.Fatal("drop: the second answer is not sent")
	}
}

func TestByteBurstDefault(t *testing.T) {
	if l := newByteLimits(limCfg(func(d *DNSConfig) { d.ClientByteRate = 512 })); l.burst != DefaultMaxUDPSize {
		t.Fatalf("at least one full answer: %v", l.burst)
	}
	if l := newByteLimits(limCfg(func(d *DNSConfig) { d.ClientByteRate = 10000 })); l.burst != 20000 {
		t.Fatalf("twice the rate: %v", l.burst)
	}
	if newByteLimits(limCfg(func(*DNSConfig) {})) != nil {
		t.Fatal("off by default")
	}
}

func TestGlobalCeiling(t *testing.T) {
	p := guardPool(func(d *DNSConfig) { d.UDPGlobalQPS = 5 })
	q := cacheQuery("example.com", 1, nil)
	self := mustAddr("127.0.0.2")
	// many forged sources: the per-client limits would see each as new, the global cap does not care
	ok, tc := 0, 0
	for i := 0; i < 20; i++ {
		c := mustAddr("10.0.0." + Itoa(i+1))
		r, admit := p.udpAdmit(q, c, self)
		if admit {
			ok++
		} else if h, _ := parseHeader(r); h.tc {
			tc++
		}
	}
	if ok > 10 || ok < 5 || ok+tc != 20 { // one-second windows: at most two windows' worth if the second turned
		t.Fatalf("admitted %d, truncated %d", ok, tc)
	}
	for i := 0; i < 10; i++ {
		if _, admit := p.udpAdmit(q, mustAddr("127.0.0.1"), self); !admit {
			t.Fatal("loopback is never capped")
		}
		if _, admit := p.udpAdmit(q, self, self); !admit {
			t.Fatal("the node's self-check is never capped")
		}
	}
	dp := guardPool(func(d *DNSConfig) { d.UDPGlobalQPS = 1; d.UDPGlobalAction = ActDrop })
	g := dp.gcap
	t0 := time.Unix(2_000_000_000, 0)
	if !g.admitQuery(t0) || g.admitQuery(t0) || !g.admitQuery(t0.Add(time.Second)) {
		t.Fatal("one a second")
	}
	dp.gcap.sec.Store(0)
	dp.gcap.n.Store(1_000_000)
	dp.gcap.sec.Store(time.Now().Unix())
	if r, admit := dp.udpAdmit(q, mustAddr("192.0.2.1"), self); admit || r != nil {
		t.Fatal("drop: nothing is sent")
	}
	// bytes
	bp := guardPool(func(d *DNSConfig) { d.UDPGlobalBytes = 1000; d.ClientAction = actRefused })
	a := bigAnswer(q, 400)
	if len(bp.udpGuard(q, a, mustAddr("10.1.0.1"), self)) != 400 || len(bp.udpGuard(q, a, mustAddr("10.2.0.1"), self)) != 400 {
		t.Fatal("800 bytes fit in 1000")
	}
	if h, _ := parseHeader(bp.udpGuard(q, a, mustAddr("10.3.0.1"), self)); !h.tc {
		// a second may have turned between the calls; then it fits
		if bp.gcap.sec.Load() == time.Now().Unix() && h.rcode != rcodeNoError {
			t.Fatalf("over the byte cap: truncate, %+v", h)
		}
	}
	if newGlobalCeiling(limCfg(func(*DNSConfig) {})) != nil {
		t.Fatal("off by default")
	}
}

func TestUDPGuardValidation(t *testing.T) {
	good := []func(*DNSConfig){
		func(d *DNSConfig) { d.AnyAction = "full" }, func(d *DNSConfig) { d.AnyAction = "refused" },
		func(d *DNSConfig) { d.MaxUDPSize = 512 }, func(d *DNSConfig) { d.MaxUDPSize = 4096 },
		func(d *DNSConfig) { d.ClientByteRate = 512; d.ClientByteBurst = 100 },
		func(d *DNSConfig) { d.UDPGlobalQPS = 50000; d.UDPGlobalBytes = 50_000_000; d.UDPGlobalAction = "drop" },
	}
	for i, f := range good {
		d := DefaultDNS()
		f(&d)
		if err := d.Validate(); err != nil {
			t.Errorf("good %d: %v", i, err)
		}
	}
	bad := []func(*DNSConfig){
		func(d *DNSConfig) { d.AnyAction = "none" }, func(d *DNSConfig) { d.MaxUDPSize = 511 },
		func(d *DNSConfig) { d.MaxUDPSize = 70000 }, func(d *DNSConfig) { d.ClientByteRate = 100 },
		func(d *DNSConfig) { d.ClientByteRate = -1 }, func(d *DNSConfig) { d.ClientByteBurst = -1 },
		func(d *DNSConfig) { d.UDPGlobalQPS = -1 }, func(d *DNSConfig) { d.UDPGlobalBytes = 10 },
		func(d *DNSConfig) { d.UDPGlobalAction = "refused" },
	}
	for i, f := range bad {
		d := DefaultDNS()
		f(&d)
		if d.Validate() == nil {
			t.Errorf("bad %d accepted", i)
		}
	}
	// the defaults are written as empty, so a config that never set them stays readable by older versions
	d := DefaultDNS()
	d.AnyAction, d.MaxUDPSize, d.UDPGlobalAction = "hinfo", 1232, "truncate"
	if err := d.Validate(); err != nil || d.AnyAction != "" || d.MaxUDPSize != 0 || d.UDPGlobalAction != "" {
		t.Fatalf("defaults not normalised: %v %+v", err, d)
	}
}

// a gateway with its own dns block follows the Settings for these, as it does for the client rate
func TestUDPGuardFollowsSettings(t *testing.T) {
	shared := DefaultDNS()
	shared.AnyAction, shared.MaxUDPSize, shared.ClientByteRate, shared.UDPGlobalQPS = AnyRefused, 900, 5000, 77
	var own DNSConfig
	own.followSettings(shared)
	if own.AnyAction != AnyRefused || own.MaxUDPSize != 900 || own.ClientByteRate != 5000 || own.UDPGlobalQPS != 77 {
		t.Fatalf("%+v", own)
	}
}
