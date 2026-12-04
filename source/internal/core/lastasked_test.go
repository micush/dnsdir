package core

import (
	"encoding/binary"
	"net/netip"
	"testing"
	"time"
)

func TestLastAsked(t *testing.T) {
	c := newRespCache(100, 3600)
	now := time.Unix(1000, 0)
	c.now = func() time.Time { return now }
	q, _ := buildQuery(7, "www.example.com", "A")
	resp := append([]byte(nil), q...)
	resp[2], resp[3] = 0x81, 0x80
	binary.BigEndian.PutUint16(resp[6:], 1)
	resp = append(resp, 0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 1, 0x2c, 0, 4, 192, 0, 2, 1)
	if !c.store("k", resp, 0, false) {
		t.Fatal("not stored")
	}
	check := func(who string, ago int) {
		t.Helper()
		d, ok := c.Detail(cacheEnc("k"))
		if !ok || d.AskedBy != who || d.AskedAgo != ago {
			t.Fatalf("asked by %q %d s ago (found %v), want %q %d", d.AskedBy, d.AskedAgo, ok, who, ago)
		}
	}
	a, b := netip.MustParseAddr("192.168.1.20"), netip.MustParseAddr("::ffff:192.168.1.30")
	check("", 0)
	c.noteAsked("k", a)
	now = now.Add(5 * time.Second)
	check("192.168.1.20", 5)
	c.Get("k", q) // no client: the daemon's own look
	check("192.168.1.20", 5)
	c.getBytes([]byte("k"), q, -1, b)
	check("192.168.1.30", 0)
	now = now.Add(askedEvery / 2)
	c.getBytes([]byte("k"), q, -1, a) // too soon to write again
	check("192.168.1.30", 0)
	now = now.Add(askedEvery)
	c.getBytes([]byte("k"), q, -1, a)
	check("192.168.1.20", 0)

	c.store("k", resp, 0, false) // a refresh keeps it
	check("192.168.1.20", 0)
	other := newRespCache(100, 3600)
	other.now = c.now
	other.Load(c.Export(10, 1<<20, 0))
	if d, ok := other.Detail(cacheEnc("k")); !ok || d.AskedBy != "" {
		t.Fatalf("handed to another node: %+v %v", d, ok)
	}
}

func TestNameForGivenByHand(t *testing.T) {
	s := NewQStats()
	s.SetNames(map[string]string{"192.168.1.20": "laptop"})
	if n := s.NameFor("192.168.1.20", 0); n != "laptop" {
		t.Fatal(n)
	}
}
