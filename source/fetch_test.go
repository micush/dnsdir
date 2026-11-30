package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	mrand "math/rand"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// bigSourceTarball is a release with a file that does not compress: an archive of a few hundred KB, many pieces.
func bigSourceTarball(t *testing.T, ver string, size int) []byte {
	t.Helper()
	blob := make([]byte, size)
	rand.Read(blob)
	return makeTgz(t, []core.SrcFile{
		{Name: "dnsdir/source/go.mod", Data: []byte("module dnsdir\n\ngo 1.24\n"), Mode: 0o644},
		{Name: "dnsdir/source/main.go", Data: []byte("package main\nfunc main(){}\n"), Mode: 0o644},
		{Name: "dnsdir/source/VERSION", Data: []byte(ver + "\n"), Mode: 0o644},
		{Name: "dnsdir/source/blob.bin", Data: blob, Mode: 0o644},
	})
}

// lossyProxy stands in front of a node like a link that drops packets: cut(i) says after how many bytes from the node connection i
// is cut (-1: never).  It counts connections and the bytes that reached the asker.
type lossyProxy struct {
	addr  string
	conns atomic.Int64
	down  atomic.Int64
	cuts  atomic.Int64
}

func newLossyProxy(t *testing.T, to string, cut func(i int64) int64) *lossyProxy {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &lossyProxy{addr: ln.Addr().String()}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			i := p.conns.Add(1) - 1
			go func() {
				defer c.Close()
				s, err := net.Dial("tcp", to)
				if err != nil {
					return
				}
				defer s.Close()
				go io.Copy(s, c)
				limit := cut(i)
				if limit < 0 {
					n, _ := io.Copy(c, s)
					p.down.Add(n)
					return
				}
				n, _ := io.Copy(c, io.LimitReader(s, limit))
				p.down.Add(n)
				p.cuts.Add(1) // the connection is cut here, mid-answer
			}()
		}
	}()
	return p
}

func (n *tnode) via(addr string) cluster.ClusterPeer {
	return cluster.ClusterPeer{Addr: addr, Fp: n.mg.cl.Node.Fingerprint()}
}

// twoWithRelease joins B to A and stages a big release on A.
func twoWithRelease(t *testing.T, size int) (a, b *tnode, next string) {
	t.Helper()
	a, b = newTNode(t, "A"), newTNode(t, "B")
	b.join(a)
	b.sync()
	if err := a.mg.UpdateAuto(false, "test"); err != nil { // these tests fetch by hand
		t.Fatal(err)
	}
	b.sync()
	next = fmt.Sprintf("%d", mustInt(core.Version())+1)
	if _, err := a.mg.UpdateUpload(bigSourceTarball(t, next, size), "alice"); err != nil {
		t.Fatal(err)
	}
	b.sync()
	return a, b, next
}

func sameStaged(t *testing.T, a, b *tnode, next string) {
	t.Helper()
	if b.mg.upd.SourceVersion() != next {
		t.Fatalf("B has v%q staged, want v%s", b.mg.upd.SourceVersion(), next)
	}
	fa, _ := a.mg.upd.Archive()
	fb, _ := b.mg.upd.Archive()
	if fa.SHA256 != fb.SHA256 {
		t.Fatal("B's staged tree is not A's")
	}
}

// The failure that was seen: every connection across the link is cut after 64 KB.  The whole archive in one request never gets
// through; in pieces of 16 KB, each its own request, it does.
func TestWholePullFailsWherePiecesGetThrough(t *testing.T) {
	defer cluster.SetFetchTuning(16<<10, 3, 10*time.Millisecond)()
	a, b, next := twoWithRelease(t, 300<<10)
	px := newLossyProxy(t, a.addr, func(int64) int64 { return 64 << 10 })
	if _, err := b.mg.cl.PullSource(context.Background(), a.via(px.addr)); err == nil {
		t.Fatal("the whole archive got through a link that cuts every connection at 64 KB: the test proves nothing")
	}
	if b.mg.upd.SourceVersion() == next {
		t.Fatal("staged after a failed pull")
	}
	if err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(px.addr)}); err != nil {
		t.Fatalf("in pieces: %v", err)
	}
	sameStaged(t, a, b, next)
	if b.mg.upd.FailedFor() != "" {
		t.Fatalf("failed for %q", b.mg.upd.FailedFor())
	}
	h := b.mg.upd.History(5)
	if len(h) == 0 || h[0].Kind != "pulled" || !strings.Contains(h[0].Detail, "in pieces") {
		t.Fatalf("history: %+v", h)
	}
}

// A link that cuts most connections at a random point: the pieces are asked for again, a round that gives up goes on from where it
// stopped in the next one, and what is staged is the release, byte for byte.
func TestFetchOverALossyLink(t *testing.T) {
	defer cluster.SetFetchTuning(16<<10, 3, 5*time.Millisecond)()
	a, b, next := twoWithRelease(t, 400<<10)
	r := mrand.New(mrand.NewSource(7))
	var mu sync.Mutex
	px := newLossyProxy(t, a.addr, func(int64) int64 {
		mu.Lock()
		defer mu.Unlock()
		if r.Intn(10) < 6 { // 6 connections in 10 are cut, somewhere in the handshake or the answer
			return int64(r.Intn(24 << 10))
		}
		return -1
	})
	rounds := 0
	for {
		rounds++
		err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(px.addr)})
		if err == nil {
			break
		}
		if rounds == 40 {
			t.Fatalf("not through after %d rounds: %v", rounds, err)
		}
	}
	sameStaged(t, a, b, next)
	if px.cuts.Load() < 10 {
		t.Fatalf("only %d connections were cut: the link was not lossy", px.cuts.Load())
	}
	t.Logf("through in %d round(s), %d connections, %d of them cut", rounds, px.conns.Load(), px.cuts.Load())
}

// A fetch that stopped half way goes on from there: what was kept is not fetched again.
func TestFetchResumes(t *testing.T) {
	defer cluster.SetFetchTuning(16<<10, 3, 5*time.Millisecond)()
	a, b, next := twoWithRelease(t, 400<<10)
	arch, err := a.mg.upd.Archive()
	if err != nil {
		t.Fatal(err)
	}
	half := len(arch.Data) / 2
	dir := b.mg.upd.FetchDir()
	os.MkdirAll(dir, 0o700)
	part := filepath.Join(dir, "v"+next+"-"+arch.SHA256[:16]+".part")
	if err := os.WriteFile(part, arch.Data[:half], 0o600); err != nil {
		t.Fatal(err)
	}
	px := newLossyProxy(t, a.addr, func(int64) int64 { return -1 })
	if err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(px.addr)}); err != nil {
		t.Fatal(err)
	}
	sameStaged(t, a, b, next)
	rest := int64(len(arch.Data) - half)
	if got := px.down.Load(); got > rest+rest/4+64<<10 { // the rest, and the handshakes and headers
		t.Fatalf("%d bytes came, %d were missing: the kept half was fetched again", got, rest)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("the pieces are left behind after staging")
	}
}

// Pieces that do not add up to the published SHA-256 are thrown away and fetched again; nothing wrong is staged.
func TestFetchChecksTheSHA(t *testing.T) {
	defer cluster.SetFetchTuning(64<<10, 3, 5*time.Millisecond)()
	a, b, next := twoWithRelease(t, 200<<10)
	arch, _ := a.mg.upd.Archive()
	dir := b.mg.upd.FetchDir()
	os.MkdirAll(dir, 0o700)
	bad := make([]byte, len(arch.Data))
	rand.Read(bad)
	part := filepath.Join(dir, "v"+next+"-"+arch.SHA256[:16]+".part")
	os.WriteFile(part, bad, 0o600)
	err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(a.addr)})
	if err == nil || !strings.Contains(err.Error(), "does not match its SHA-256") {
		t.Fatalf("a corrupt archive: %v", err)
	}
	if b.mg.upd.SourceVersion() == next {
		t.Fatal("a corrupt archive was staged")
	}
	if err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(a.addr)}); err != nil {
		t.Fatal(err)
	}
	sameStaged(t, a, b, next)
}

// A node that does not answer is passed over for the next one that offers the release.
func TestFetchFromTheNextNode(t *testing.T) {
	defer cluster.SetFetchTuning(64<<10, 2, 5*time.Millisecond)()
	a, b, next := twoWithRelease(t, 200<<10)
	dead := newLossyProxy(t, a.addr, func(int64) int64 { return 0 }) // every connection cut at once
	if err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(dead.addr), a.via(a.addr)}); err != nil {
		t.Fatal(err)
	}
	sameStaged(t, a, b, next)
}

// From a node older than the fetch (no /cluster/source/info) the whole archive is fetched as before.
func TestFetchFromAnOlderNode(t *testing.T) {
	defer func() { cluster.ServePieces = true }()
	cluster.ServePieces = false
	a, b, next := twoWithRelease(t, 100<<10)
	if err := b.mg.cl.FetchFromPeers(context.Background(), next, []cluster.ClusterPeer{a.via(a.addr)}); err != nil {
		t.Fatal(err)
	}
	sameStaged(t, a, b, next)
	if h := b.mg.upd.History(5); len(h) == 0 || !strings.Contains(h[0].Detail, "older node") {
		t.Fatalf("history: %+v", h)
	}
}

// The update loop fetches a newer release offered by another node in the background, whether or not this node is to take it, and
// shows how far it is; a node that is still fetching is not waited for by the ones behind it in the order.
func TestBackgroundFetchAndTheOrder(t *testing.T) {
	defer cluster.SetFetchTuning(16<<10, 3, 5*time.Millisecond)()
	a, b, next := twoWithRelease(t, 200<<10)
	b.mg.UpdateTick(context.Background()) // auto-update is off and B is not queued: it fetches all the same
	deadline := time.Now().Add(20 * time.Second)
	for b.mg.upd.SourceVersion() != next {
		if time.Now().After(deadline) {
			fs, _ := b.mg.cl.Fetching()
			t.Fatalf("not fetched in the background: %+v", fs)
		}
		time.Sleep(50 * time.Millisecond)
	}
	sameStaged(t, a, b, next)
	if b.mg.upd.FailedFor() != "" {
		t.Fatal("marked failed")
	}

	// the order: three nodes, the first in it fetching a release no node offers yet
	ns := []*tnode{newTNode(t, "C"), newTNode(t, "D"), newTNode(t, "E")}
	ns[1].join(ns[0])
	ns[2].join(ns[0])
	sort.Slice(ns, func(i, j int) bool { return ns[i].addr < ns[j].addr })
	for i := 0; i < 2; i++ {
		for _, n := range ns {
			n.sync()
		}
	}
	later := fmt.Sprintf("%d", mustInt(core.Version())+2)
	if !ns[1].mg.cl.ShouldWaitForOthers(later, ns[1].mg.upd.Intent()) {
		t.Skip("test set-up: the second node does not wait for the first here, so the fetch cannot be seen to change it")
	}
	ns[0].mg.cl.EnsureFetch(later)
	if fs, ok := ns[0].mg.cl.Fetching(); !ok || fs.Version != later {
		t.Fatalf("not fetching: %+v %v", fs, ok)
	}
	ns[1].sync()
	if ns[1].mg.cl.ShouldWaitForOthers(later, ns[1].mg.upd.Intent()) {
		t.Fatal("waits for a node that is still fetching the release")
	}
	var row *core.UpdateNode
	for _, n := range ns[1].mg.cl.UpdateNodes() {
		if n.Addr == ns[0].addr {
			n := n
			row = &n
		}
	}
	if row == nil || row.Fetching != later {
		t.Fatalf("the Upgrade page's row for the fetching node: %+v", row)
	}
}
