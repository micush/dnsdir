package main

import (
	"encoding/binary"
	"strings"
)

func wireName(n string) []byte {
	var b []byte
	if n != "." && n != "" {
		for _, l := range strings.Split(strings.TrimSuffix(n, "."), ".") {
			b = append(b, byte(len(l)))
			b = append(b, l...)
		}
	}
	return append(b, 0)
}

func rr(owner string, typ uint16, ttl uint32, rdata []byte) []byte {
	b := wireName(owner)
	b = binary.BigEndian.AppendUint16(b, typ)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint32(b, ttl)
	b = binary.BigEndian.AppendUint16(b, uint16(len(rdata)))
	return append(b, rdata...)
}
