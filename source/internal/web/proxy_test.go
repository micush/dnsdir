package web

import (
	"testing"
)

func TestProxyAllowed(t *testing.T) {
	ok := []struct{ m, p string }{
		{"GET", "/api/canvas"}, {"PUT", "/api/config"}, {"GET", "/api/versions/diff?a=1&b=2"},
		{"POST", "/api/tls/install"}, {"GET", "/api/versions"}, {"POST", "/api/assert-agc"}, {"GET", "/api/dns"},
		// the Cluster and Upgrade pages follow the picked node too
		{"GET", "/api/cluster"}, {"POST", "/api/cluster/leave"}, {"POST", "/api/cluster/promote"},
		{"GET", "/api/update"}, {"POST", "/api/update/apply"}, {"POST", "/api/update/upload"}, {"POST", "/api/update/push"},
		{"GET", "/api/power"}, {"POST", "/api/power"}, {"GET", "/api/nodepause"}, {"POST", "/api/nodepause"}, {"GET", "/api/log?level=warn&q=x"}, {"GET", "/api/qstats?from=1d"}, {"GET", "/api/whois?domain=example.com"}, {"GET", "/api/host?from=1d"}, {"GET", "/api/dnsupdates"},
	}
	for _, c := range ok {
		if err := ProxyAllowed(c.m, c.p); err != nil {
			t.Errorf("%s %s refused: %v", c.m, c.p, err)
		}
	}
	bad := []struct{ m, p string }{
		{"POST", "/api/login"}, {"POST", "/api/logout"}, {"GET", "/api/clusterx"}, {"GET", "/api/updates"},
		{"GET", "/api/session"}, {"POST", "/api/proxy"}, {"GET", "/api/proxy?node=x&path=/api/canvas"},
		{"GET", "/api/../login"}, {"GET", "/api/canvas/../login"}, {"GET", "/api/%2e%2e/login"},
		{"GET", "/api/canvas%2f..%2flogin"}, {"GET", "/api/configx"}, {"GET", "/api/"}, {"GET", "/"},
		{"GET", "/app/core.js"}, {"GET", "//evil/api/canvas"}, {"GET", "http://evil/api/canvas"},
		{"DELETE", "/api/config"}, {"GET", "/api/canvas\r\nX: y"}, {"GET", ""},
	}
	for _, c := range bad {
		if err := ProxyAllowed(c.m, c.p); err == nil {
			t.Errorf("%s %q was allowed", c.m, c.p)
		}
	}
}
