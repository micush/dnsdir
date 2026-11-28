package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"strconv"
	"testing"

	"dnsdir/internal/core"
)

func b64url(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func mustInt(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		panic(err)
	}
	return n
}

func makeTgz(t *testing.T, files []core.SrcFile) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, f := range files {
		if err := tw.WriteHeader(&tar.Header{Name: f.Name, Mode: int64(f.Mode), Size: int64(len(f.Data)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		tw.Write(f.Data)
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

func init() { core.DnsRetryEvery = 0 } // see dnsRetryEvery; the tests of the retries set it themselves
