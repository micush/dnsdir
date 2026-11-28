package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// ── cluster nonces ───────────────────────────────────────────────────────────

func TestNonceSweepIsNotPerRequest(t *testing.T) {
	a, b := twoNodeCluster(t)
	bc, _ := b.mg.cl.Node.Identity()
	secret := a.mg.cl.Node.Secret()
	self := b.mg.cl.Node.Self()
	call := func() int {
		code, _ := rawPeerCall(t, secret, a, self, &bc, "/cluster/status")
		return code
	}
	expired := func(n int) {
		a.mg.cl.Mu.Lock()
		for i := 0; i < n; i++ {
			a.mg.cl.Nonces["old-"+core.Itoa(i)] = time.Now().Add(-time.Minute)
		}
		a.mg.cl.Mu.Unlock()
	}
	size := func() int {
		a.mg.cl.Mu.Lock()
		defer a.mg.cl.Mu.Unlock()
		return len(a.mg.cl.Nonces)
	}
	// a sweep has just been done: expired entries wait for the next one
	a.mg.cl.Mu.Lock()
	a.mg.cl.NonceSweep = time.Now().Add(time.Hour)
	a.mg.cl.Mu.Unlock()
	expired(500)
	before := size()
	if call() != 200 {
		t.Fatal("a request was refused")
	}
	if size() < before {
		t.Fatalf("the table was swept on a request (%d -> %d entries)", before, size())
	}
	// when the time for a sweep has come, the next request does it
	a.mg.cl.Mu.Lock()
	a.mg.cl.NonceSweep = time.Time{}
	a.mg.cl.Mu.Unlock()
	if call() != 200 {
		t.Fatal("a request was refused")
	}
	if size() > 50 {
		t.Fatalf("expired entries were not swept: %d left", size())
	}
	// above the size limit the sweep is at once
	a.mg.cl.Mu.Lock()
	a.mg.cl.NonceSweep = time.Now().Add(time.Hour)
	a.mg.cl.Mu.Unlock()
	expired(cluster.MaxNonces + 10)
	call()
	if size() > 50 {
		t.Fatalf("a table above the limit was not swept: %d left", size())
	}
}

func TestReplayIsStillRefused(t *testing.T) {
	a, b := twoNodeCluster(t)
	bc, _ := b.mg.cl.Node.Identity()
	secret := a.mg.cl.Node.Secret()
	self := b.mg.cl.Node.Self()
	pj, _ := json.Marshal(self)
	peerHdr := base64.StdEncoding.EncodeToString(pj)
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	nonce := core.RandHex(12)
	send := func() int {
		req, _ := http.NewRequest("GET", cluster.PeerURL("/cluster/status"), nil)
		req.Header.Set("X-Ddgw-Peer", peerHdr)
		req.Header.Set("X-Ddgw-Ts", ts)
		req.Header.Set("X-Ddgw-Nonce", nonce)
		sum := sha256.Sum256(nil)
		h := hex.EncodeToString(sum[:])
		req.Header.Set("X-Ddgw-Body", h)
		req.Header.Set("X-Ddgw-Sig", cluster.SignMessageHash(secret, peerHdr, ts, nonce, "GET", "/cluster/status", h))
		res, err := cluster.PinnedClientAs(a.addr, a.mg.cl.Node.Fingerprint(), 5*time.Second, &bc).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if send() != 200 {
		t.Fatal("the first request was refused")
	}
	if send() != 401 {
		t.Fatal("a replayed request was accepted")
	}
}
