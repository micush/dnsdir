package cluster

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"dnsdir/internal/core"
)

// The peer call answers with this node's own buckets, for a gateway, a server or a domain.
func TestClusterHistHandler(t *testing.T) {
	c := &Cluster{}
	core.Srvhist.Series(core.GwKey(9991)).AddOK()
	now := time.Now()
	ask := func(key string) (int, core.SrvRaw) {
		b, _ := json.Marshal(core.HistAsk{Key: key, From: now.Add(-time.Hour).Unix(), To: now.Unix()})
		rw := httptest.NewRecorder()
		c.handleHist(rw, httptest.NewRequest("POST", "/cluster/hist", bytes.NewReader(b)), ClusterPeer{}, b)
		var r core.SrvRaw
		json.Unmarshal(rw.Body.Bytes(), &r)
		return rw.Code, r
	}
	if code, r := ask(core.GwKey(9991)); code != 200 || !r.Known || len(r.B) == 0 || r.Key != core.GwKey(9991) {
		t.Fatalf("gateway: %d %+v", code, r)
	}
	core.Srvhist.Series("192.0.2.1:53").AddPrOK()
	if code, r := ask("192.0.2.1:53"); code != 200 || !r.Known {
		t.Errorf("a server's history is answered too: %d %+v", code, r)
	}
	if code, _ := ask(""); code != http.StatusBadRequest {
		t.Errorf("an empty key answered (%d)", code)
	}
}
