package core

import (
	"encoding/binary"
	"net/netip"
	"testing"
)

// an added answer: what the node asks, and who is served from it
func TestAddedAnswerServesAnyClient(t *testing.T) {
	c := newRespCache(100, 3600)
	base, _ := buildQuery(7, "WWW.Example.com", "A")
	resp := append([]byte(nil), base...)
	binary.BigEndian.PutUint16(resp[2:], 0x81a0) // QR RD RA AD
	binary.BigEndian.PutUint16(resp[6:], 1)
	binary.BigEndian.PutUint16(resp[10:], 1)
	resp = append(resp, 0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 1, 0x2c, 0, 4, 192, 0, 2, 1)
	resp = append(resp, 0, 0, 41, 4, 0xd0, 0, 0, 0, 0, 0, 0) // OPT

	var qi qinfo
	parseQuestion(base, &qi)
	get := func(q []byte, tcp bool) []byte {
		var i qinfo
		parseQuestion(q, &i)
		return c.getAdded(q, &i, tcp, netip.Addr{})
	}
	if get(base, false) != nil {
		t.Fatal("served from a cache nothing was added to")
	}
	key := string(addedKey(nil, &qi, 1))
	if !c.store(key, resp, 0, false) {
		t.Fatal("not stored")
	}

	plain := get(base, false)
	if plain == nil {
		t.Fatal("a plain query is not served")
	}
	if binary.BigEndian.Uint16(plain) != 7 || plain[3]&0x20 != 0 || binary.BigEndian.Uint16(plain[10:]) != 0 || len(plain) != len(base)+16 {
		t.Fatalf("plain query: AD kept, OPT kept or wrong id: % x", plain)
	}
	if string(plain[12:len(base)]) != string(base[12:]) {
		t.Fatal("the client's spelling is not kept")
	}
	edns := append(append([]byte(nil), base...), 0, 0, 41, 4, 0xd0, 0, 0, 0, 0, 0, 0)
	edns[11] = 1
	edns[3] |= 0x20
	if r := get(edns, false); r == nil || r[3]&0x20 == 0 || binary.BigEndian.Uint16(r[10:]) != 1 {
		t.Fatalf("EDNS query with AD: % x", r)
	}
	if get(base, true) == nil {
		t.Fatal("TCP not served")
	}
	for name, change := range map[string]func(q []byte){
		"DO":    func(q []byte) { q[len(q)-4] |= 0x80 },
		"CD":    func(q []byte) { q[3] |= 0x10 },
		"no RD": func(q []byte) { q[2] &^= 1 },
	} {
		q := append([]byte(nil), edns...)
		change(q)
		if get(q, false) != nil {
			t.Errorf("%s query served", name)
		}
	}

	// listed as added, whoever's key it would otherwise have been; handed to a starting node it still serves
	d, ok := c.Detail(cacheEnc(key))
	if !ok || !d.Added || d.Transport != "added" || d.Subnet != "" || d.Flags != "" {
		t.Fatalf("detail: %+v %v", d, ok)
	}
	other := newRespCache(100, 3600)
	if other.Load(c.Export(10, 1<<20, 0)) != 1 || !other.added.Load() {
		t.Fatal("warm start loses the added answer")
	}
	// a client's own key still comes first and is not the added one
	if k, _ := c.KeyFor(base, false, netip.MustParseAddr("192.168.1.9"), true, 24, 56); k == key || c.Get(k, base) != nil {
		t.Fatal("client key")
	}
	if c.flushName("www.example.com") != 1 || get(base, false) != nil {
		t.Fatal("flush by name does not remove it")
	}
}

func TestAddedAnswerTooBigForUDP(t *testing.T) {
	c := newRespCache(100, 3600)
	q, _ := buildQuery(1, "big.example.com", "TXT")
	resp := append([]byte(nil), q...)
	resp[2], resp[3] = 0x81, 0x80
	binary.BigEndian.PutUint16(resp[6:], 3)
	for i := 0; i < 3; i++ {
		resp = append(resp, 0xc0, 0x0c, 0, 16, 0, 1, 0, 0, 1, 0x2c, 0, 201, 200)
		resp = append(resp, make([]byte, 200)...)
	}
	var qi qinfo
	parseQuestion(q, &qi)
	if !c.store(string(addedKey(nil, &qi, 1)), resp, 0, false) {
		t.Fatal("not stored")
	}
	if c.getAdded(q, &qi, false, netip.Addr{}) != nil {
		t.Fatal("over 512 bytes served to a UDP client without EDNS")
	}
	if c.getAdded(q, &qi, true, netip.Addr{}) == nil {
		t.Fatal("not served over TCP")
	}
}

func TestCacheQuestion(t *testing.T) {
	for _, bad := range [][2]string{{"", "A"}, {"a b", "A"}, {"10.1.1.1", "A"}, {"example.com", "ANY"}, {"example.com", "AXFR"}, {"example.com", "nope"}} {
		if _, _, err := CacheQuestion(bad[0], bad[1]); err == nil {
			t.Errorf("%q %q accepted", bad[0], bad[1])
		}
	}
	if n, qt, err := CacheQuestion(" _sip._tcp.Example.COM. ", "srv"); err != nil || n != "_sip._tcp.example.com" || qt != 33 {
		t.Fatal(n, qt, err)
	}
	if n, qt, err := CacheQuestion(".", "NS"); err != nil || n != "." || qt != 2 {
		t.Fatal(n, qt, err)
	}
}
