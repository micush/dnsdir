package core

import (
	"strings"
	"testing"
)

func TestCleanHostname(t *testing.T) {
	for in, want := range map[string]string{"ns5": "ns5", " NS5 ": "ns5", "dns-1.corp.example": "dns-1.corp.example", "a": "a"} {
		if got, err := CleanHostname(in); err != nil || got != want {
			t.Errorf("%q: %q %v", in, got, err)
		}
	}
	long := strings.Repeat("a", 64)
	for _, in := range []string{"", " ", "-ns", "ns-", "n s", "ns_1", "ns..1", ".ns", "ns.", "ns;reboot", "n\ns", long, strings.Repeat("a.", 130)} {
		if got, err := CleanHostname(in); err == nil {
			t.Errorf("%q accepted as %q", in, got)
		}
	}
}

func TestRewriteHosts(t *testing.T) {
	body := "127.0.0.1\tlocalhost\n127.0.1.1 ns1.corp.example ns1 # this host\n10.0.0.9 other ns1x\n# ns1 stays in a comment\n::1 localhost ip6-localhost\n"
	out, ok := RewriteHosts(body, "ns1.corp.example", "ns7.corp.example")
	want := "127.0.0.1\tlocalhost\n127.0.1.1 ns7.corp.example ns7 # this host\n10.0.0.9 other ns1x\n# ns1 stays in a comment\n::1 localhost ip6-localhost\n"
	if !ok || out != want {
		t.Fatalf("ok=%v\n%q\nwant\n%q", ok, out, want)
	}
	out, ok = RewriteHosts("127.0.1.1 ns1\n10.0.0.1 ns1\n", "ns1", "box")
	if !ok || out != "127.0.1.1 box\n10.0.0.1 box\n" {
		t.Fatalf("short name: %v %q", ok, out)
	}
	if out, ok := RewriteHosts("127.0.0.1 localhost\n", "ns1", "box"); ok || out != "127.0.0.1 localhost\n" {
		t.Fatalf("no entry: %v %q", ok, out)
	}
	// the address column is never touched, even when it looks like the name
	if out, _ := RewriteHosts("ns1 ns1\n", "ns1", "box"); out != "ns1 box\n" {
		t.Fatalf("address field: %q", out)
	}
}
