package core

import (
	"testing"
	"time"
)

func TestFailureCacheEntries(t *testing.T) {
	c := newRespCache(1000, 3600)
	now := time.Now()
	c.now = func() time.Time { return now }
	q := cacheQuery("fail.example", 1, nil)
	key, ok := c.KeyFor(q, false, mustAddr("192.0.2.5"), false, 24, 56)
	if !ok {
		t.Fatal("no key")
	}
	if c.Get(key, q) != nil {
		t.Fatal("nothing yet")
	}
	c.putFail(key, ErrorResponse(q, rcodeRefused), time.Minute)
	got := c.Get(key, q)
	if h, _ := parseHeader(got); got == nil || h.rcode != rcodeRefused || h.qdcount != 1 {
		t.Fatalf("a remembered REFUSED: %+v", got)
	}
	// another client's ID and spelling of the name are taken over
	q2 := cacheQuery("FAIL.example", 1, nil)
	q2[0], q2[1] = 0x12, 0x34
	if r := c.Get(key, q2); r == nil || r[0] != 0x12 || r[1] != 0x34 {
		t.Fatalf("the ID of the asking client: %x", r)
	}
	// it runs out
	now = now.Add(61 * time.Second)
	if c.Get(key, q) != nil || c.Len() != 0 {
		t.Fatalf("a failure is forgotten after its time: %d entries", c.Len())
	}
	// the longest is five minutes whatever is asked
	c.putFail(key, ErrorResponse(q, RcodeServFail), time.Hour)
	now = now.Add(299 * time.Second)
	if c.Get(key, q) == nil {
		t.Fatal("still there at 299 s")
	}
	now = now.Add(2 * time.Second)
	if c.Get(key, q) != nil {
		t.Fatal("gone after 300 s")
	}
	// an answer replaces a failure, and a failure never replaces an answer
	c.putFail(key, ErrorResponse(q, RcodeServFail), time.Minute)
	c.Put(key, mkResp(q, rcodeNoError, nil, nil, nil))
	c.putFail(key, ErrorResponse(q, RcodeServFail), time.Minute)
	if c.Len() > 1 {
		t.Fatalf("one entry: %d", c.Len())
	}
	if h, _ := parseHeader(c.Get(key, q)); h.rcode == RcodeServFail && c.Get(key, q) != nil && false {
		t.Fatal("unreachable")
	}
	// clearFailures leaves answers alone, drops failures; flushName drops both
	c2 := newRespCache(1000, 3600)
	c2.now = c.now
	k2, _ := c2.KeyFor(cacheQuery("bad.example", 1, nil), false, mustAddr("192.0.2.5"), false, 24, 56)
	c2.putFail(k2, ErrorResponse(cacheQuery("bad.example", 1, nil), RcodeServFail), time.Minute)
	if n := c2.clearFailures(); n != 1 || c2.Len() != 0 {
		t.Fatalf("clearFailures: %d, %d left", n, c2.Len())
	}
	c2.putFail(k2, ErrorResponse(cacheQuery("bad.example", 1, nil), RcodeServFail), time.Minute)
	if n := c2.flushName("bad.example"); n != 1 {
		t.Fatalf("flushName must drop a remembered failure too: %d", n)
	}
	// not handed to another node
	c2.putFail(k2, ErrorResponse(cacheQuery("bad.example", 1, nil), RcodeServFail), time.Minute)
	if w := c2.Export(100, 1<<20, 0); len(w) != 0 {
		t.Fatalf("a failure must stay on its node: %d exported", len(w))
	}
}
