package main

import (
	"encoding/binary"
	"net/netip"
	"testing"

	"dnsdir/internal/core"
)

func cacheQuery(name string, qt uint16, mut func(q []byte) []byte) []byte {
	q := make([]byte, 12)
	binary.BigEndian.PutUint16(q, 0x1111)
	q[2] = 0x01 // RD
	binary.BigEndian.PutUint16(q[4:], 1)
	q = append(q, wireName(name)...)
	q = binary.BigEndian.AppendUint16(q, qt)
	q = binary.BigEndian.AppendUint16(q, 1)
	if mut != nil {
		q = mut(q)
	}
	return q
}

// mkResp builds a response to q with the given records.
func mkResp(q []byte, rcode int, answers, authority, additional [][]byte) []byte {
	qEnd, _ := core.QuestionEnd(q)
	r := append([]byte(nil), q[:qEnd]...)
	r[2] = 0x80 | q[2]&0x01 | 0x00
	r[3] = 0x80 | byte(rcode)
	binary.BigEndian.PutUint16(r[4:], 1)
	binary.BigEndian.PutUint16(r[6:], uint16(len(answers)))
	binary.BigEndian.PutUint16(r[8:], uint16(len(authority)))
	binary.BigEndian.PutUint16(r[10:], uint16(len(additional)))
	for _, l := range [][][]byte{answers, authority, additional} {
		for _, x := range l {
			r = append(r, x...)
		}
	}
	return r
}

func aRR(name string, ttl uint32) []byte { return rr(name, core.TypeA, ttl, []byte{192, 0, 2, 1}) }

func key(t *testing.T, c *core.RespCache, q []byte, tcp bool, client string, ecs bool) string {
	t.Helper()
	k, ok := c.KeyFor(q, tcp, netip.MustParseAddr(client), ecs, 24, 56)
	if !ok {
		t.Fatalf("query %x should be cacheable", q)
	}
	return k
}
