package cluster

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"dnsdir/internal/core"
)

// ── fetching a release from the other nodes ─────────────────────────────────────────────────────────────────────
//
// A release uploaded on one node reaches the others in the background, as soon as they see it offered, not when their turn to update
// comes.  It comes in pieces (fetchChunk bytes), each asked for on its own with a short timeout and asked again when it fails, and the
// pieces are kept on disk: a link that drops packets costs the pieces that were cut off, not the whole archive, and a fetch that stops
// (a restart, every node out of reach) goes on from where it was.  When one node does not answer, the next one that offers the same
// archive (the same SHA-256) is asked for the rest.  The whole archive is checked against the SHA-256 its node published before it is
// staged.
//
// Before v68 (dnsdir), v64 (logdir) and v255 (netdir) a node pulled the whole archive in one request when its turn came, with one
// try: a lossy link made it fail, the version was marked failed, and the rest of the cluster held behind it.  A node of those versions
// has no /cluster/source/info: from it the whole archive is fetched as before, and tried again until it comes.
//
// A fetch never marks the version failed.  While it runs, the node says so in its status (Fetching): the Upgrade page shows how far it
// is, and the rolling update does not wait for it (ShouldWaitForOthers): the nodes that have the release go first.

// fetchChunk is the size of a piece.  A var so tests can make it small.
var fetchChunk = 256 << 10

// fetchChunkTimeout is how long one piece may take; fetchTries is how often a piece is asked for from one node before the next is
// asked.  Vars so tests can shorten them.
var (
	fetchChunkTimeout = 30 * time.Second
	fetchInfoTimeout  = 15 * time.Second
	fetchTries        = 4
	fetchRetryWait    = time.Second
	fetchBackoffMin   = 5 * time.Second
	fetchBackoffMax   = time.Minute
	legacyPullTimeout = 5 * time.Minute // the whole archive from a node older than the fetch
)

// SourceInfo is what a node says of the archive it offers (GET /cluster/source/info).
type SourceInfo struct {
	Version string `json:"version"`
	Size    int64  `json:"size"`
	SHA256  string `json:"sha256"`
}

type sourceChunkReq struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
	Off     int64  `json:"off"`
	N       int    `json:"n"`
}

// maxChunk is the most one request may ask for.
const maxChunk = 4 << 20

// FetchState is how far the fetch of a release is, for the status and the Upgrade page.
type FetchState struct {
	Version string `json:"version"`
	Done    int64  `json:"done"`
	Size    int64  `json:"size"`
	From    string `json:"from,omitempty"`
	Err     string `json:"error,omitempty"` // the last thing that went wrong (it is tried again)
}

// Pct is how much has come, 0 to 99 (100 only once it is staged, and then there is no fetch).
func (s FetchState) Pct() int {
	if s.Size <= 0 {
		return 0
	}
	p := int(s.Done * 100 / s.Size)
	if p > 99 {
		p = 99
	}
	return p
}

type srcFetcher struct {
	mu      sync.Mutex
	st      FetchState
	running bool
	cancel  context.CancelFunc
	good    string // the node the last piece came from: asked first next time
	lastLog string
}

func (c *Cluster) fetcher() *srcFetcher {
	c.Mu.Lock()
	defer c.Mu.Unlock()
	if c.fetch == nil {
		c.fetch = &srcFetcher{}
	}
	return c.fetch
}

// have is the newest version this node has: the one staged, or the one it runs (with nothing staged, "" is not a version).
func (c *Cluster) have() string { return Max2(c.Mg.Updater().SourceVersion(), core.Version()) }

// Fetching says which release this node is fetching and how far it is (ok false: none).
func (c *Cluster) Fetching() (FetchState, bool) {
	f := c.fetcher()
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.running || !core.VersionGreater(f.st.Version, c.have()) {
		return FetchState{}, false
	}
	return f.st, true
}

// EnsureFetch starts fetching target in the background unless it is staged here or already being fetched.  A newer target replaces
// one that is being fetched.
func (c *Cluster) EnsureFetch(target string) {
	if !core.VersionGreater(target, c.have()) {
		return
	}
	f := c.fetcher()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.running && !core.VersionGreater(target, f.st.Version) {
		return
	}
	if f.cancel != nil {
		f.cancel()
	}
	c.Mu.Lock()
	base := c.runCtx
	c.Mu.Unlock()
	if base == nil {
		base = context.Background()
	}
	ctx, cancel := context.WithCancel(base)
	f.st, f.running, f.cancel = FetchState{Version: target}, true, cancel
	core.Infof("update: fetching v%s from the other nodes in the background", target)
	go c.fetchLoop(ctx, f, target)
}

// fetchLoop fetches target until it is staged, a newer one replaces it, or the node stops; after a round that failed it waits, longer
// each time up to fetchBackoffMax.
func (c *Cluster) fetchLoop(ctx context.Context, f *srcFetcher, target string) {
	defer func() {
		f.mu.Lock()
		if f.st.Version == target {
			f.running = false
		}
		f.mu.Unlock()
	}()
	wait := fetchBackoffMin
	for {
		if !core.VersionGreater(target, c.have()) {
			return
		}
		err := c.FetchSource(ctx, target)
		if err == nil || ctx.Err() != nil {
			return
		}
		f.mu.Lock()
		f.st.Err = err.Error()
		if f.lastLog != f.st.Err {
			f.lastLog = f.st.Err
			core.Warnf("update: fetching v%s: %v (trying again)", target, err)
		}
		f.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		if wait *= 2; wait > fetchBackoffMax {
			wait = fetchBackoffMax
		}
	}
}

// sourcePeers are the reachable nodes that offer target, the one the last piece came from first.
func (c *Cluster) sourcePeers(target, good string) []ClusterPeer {
	snap := c.Node.Snapshot()
	c.Mu.Lock()
	defer c.Mu.Unlock()
	var out []ClusterPeer
	for _, p := range snap.Peers {
		if pi := c.Info[p.Addr]; pi != nil && pi.Reachable && pi.Msg.SourceVersion == target {
			out = append(out, p)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Addr == good && out[j].Addr != good })
	return out
}

// FetchSource is one round of fetching target: every node that offers it is tried in turn until the archive is whole, checked and
// staged.
func (c *Cluster) FetchSource(ctx context.Context, target string) error {
	f := c.fetcher()
	f.mu.Lock()
	good := f.good
	f.mu.Unlock()
	peers := c.sourcePeers(target, good)
	if len(peers) == 0 {
		return fmt.Errorf("no reachable node offers v%s", target)
	}
	return c.fetchFrom(ctx, target, peers)
}

// fetchFrom fetches target from peers, in that order.
func (c *Cluster) fetchFrom(ctx context.Context, target string, peers []ClusterPeer) error {
	var errs []string
	for _, p := range peers {
		info, err := c.sourceInfo(ctx, p)
		var pe *PeerError
		if errors.As(err, &pe) && pe.Status == http.StatusNotFound && !strings.Contains(pe.Msg, "no source") {
			// an older node: no pieces, only the whole archive
			if err = c.legacyPull(ctx, p, target); err == nil {
				return nil
			}
		} else if err == nil && info.Version != target {
			err = fmt.Errorf("it offers v%s now", info.Version)
		} else if err == nil {
			if err = c.fetchPieces(ctx, p, info); err == nil {
				return nil
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		errs = append(errs, p.Addr+": "+err.Error())
	}
	return errors.New(strings.Join(errs, "; "))
}

func (c *Cluster) sourceInfo(ctx context.Context, p ClusterPeer) (SourceInfo, error) {
	var info SourceInfo
	cctx, cancel := context.WithTimeout(ctx, fetchInfoTimeout)
	defer cancel()
	err := c.callRaw(cctx, p, "GET", "/cluster/source/info", nil, func(r io.Reader) error {
		return json.NewDecoder(io.LimitReader(r, 64<<10)).Decode(&info)
	}, fetchInfoTimeout, nil)
	if err == nil && (info.Size <= 0 || info.Size > core.MaxUploadBytes || len(info.SHA256) != 64) {
		err = fmt.Errorf("a bad description of the archive (%d bytes, sha256 %q)", info.Size, info.SHA256)
	}
	return info, err
}

// partPath is where the pieces of one archive are kept: by version and SHA-256, so the rest can come from any node with the same one.
func (c *Cluster) partPath(info SourceInfo) string {
	return filepath.Join(c.Mg.Updater().FetchDir(), "v"+info.Version+"-"+info.SHA256[:16]+".part")
}

// fetchPieces fetches what is still missing of info's archive from p, a piece at a time, each tried fetchTries times; then checks the
// whole and stages it.
func (c *Cluster) fetchPieces(ctx context.Context, p ClusterPeer, info SourceInfo) error {
	f := c.fetcher()
	dir := c.Mg.Updater().FetchDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	part := c.partPath(info)
	cleanOtherParts(dir, filepath.Base(part))
	fh, err := os.OpenFile(part, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer fh.Close()
	st, err := fh.Stat()
	if err != nil {
		return err
	}
	off := st.Size()
	if off > info.Size { // not this archive after all
		fh.Truncate(0)
		off = 0
	}
	set := func(from string) {
		f.mu.Lock()
		f.st.Done, f.st.Size, f.st.From = off, info.Size, from
		f.mu.Unlock()
	}
	set(p.Addr)
	for off < info.Size {
		n := int(min(int64(fetchChunk), info.Size-off))
		var data []byte
		var err error
		for try := 0; try < fetchTries; try++ {
			if try > 0 {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(fetchRetryWait << (try - 1)):
				}
			}
			if data, err = c.sourceChunk(ctx, p, info, off, n); err == nil {
				break
			}
			var pe *PeerError
			if errors.As(err, &pe) && pe.Status == http.StatusConflict { // its archive changed: ask again from the start
				return err
			}
		}
		if err != nil {
			return fmt.Errorf("the piece at %d of %d bytes: %w", off, info.Size, err)
		}
		if _, err := fh.WriteAt(data, off); err != nil {
			return err
		}
		off += int64(n)
		set(p.Addr)
		f.mu.Lock()
		f.good, f.st.Err = p.Addr, ""
		f.mu.Unlock()
	}
	if err := fh.Sync(); err != nil {
		return err
	}
	body, err := os.ReadFile(part)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != info.SHA256 {
		os.Remove(part)
		return fmt.Errorf("the archive does not match its SHA-256 (%s): fetched again from the start", info.SHA256[:16])
	}
	ver, err := c.Mg.Updater().ExtractSource(body)
	if err != nil {
		os.Remove(part)
		return fmt.Errorf("staging it: %w", err)
	}
	os.Remove(part)
	c.Mg.Updater().Record(core.UpdateEvent{Node: c.SelfAddrForEvents(), Kind: "pulled", To: ver, Detail: fmt.Sprintf("source from %s (%d bytes in pieces, sha256 %s)", p.Addr, info.Size, info.SHA256[:16])})
	core.Infof("update: fetched v%s (%d bytes, sha256 %s, last piece from %s)", ver, info.Size, info.SHA256[:16], p.Addr)
	return nil
}

// cleanOtherParts removes pieces of other archives (an older release, or one whose node packed it differently).
func cleanOtherParts(dir, keep string) {
	es, _ := os.ReadDir(dir)
	for _, e := range es {
		if e.Name() != keep && strings.HasSuffix(e.Name(), ".part") {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

func (c *Cluster) sourceChunk(ctx context.Context, p ClusterPeer, info SourceInfo, off int64, n int) ([]byte, error) {
	body, _ := json.Marshal(sourceChunkReq{Version: info.Version, SHA256: info.SHA256, Off: off, N: n})
	cctx, cancel := context.WithTimeout(ctx, fetchChunkTimeout)
	defer cancel()
	buf := make([]byte, n)
	err := c.callRaw(cctx, p, "POST", "/cluster/source/chunk", body, func(r io.Reader) error {
		if _, err := io.ReadFull(r, buf); err != nil {
			return fmt.Errorf("cut off: %w", err)
		}
		return nil
	}, fetchChunkTimeout, nil)
	return buf, err
}

// legacyPull fetches the whole archive from a node older than the fetch, the way it was always fetched (with a longer timeout).
func (c *Cluster) legacyPull(ctx context.Context, p ClusterPeer, target string) error {
	cctx, cancel := context.WithTimeout(ctx, legacyPullTimeout)
	defer cancel()
	var body []byte
	err := c.callRaw(cctx, p, "GET", "/cluster/source", nil, func(r io.Reader) error {
		var err error
		body, err = io.ReadAll(r)
		return err
	}, legacyPullTimeout, nil)
	if err != nil {
		return err
	}
	ver, err := c.Mg.Updater().ExtractSource(body)
	if err != nil {
		return fmt.Errorf("staging it: %w", err)
	}
	if ver != target {
		core.Warnf("update: %s sent v%s, not v%s", p.Addr, ver, target)
	}
	c.Mg.Updater().Record(core.UpdateEvent{Node: c.SelfAddrForEvents(), Kind: "pulled", To: ver, Detail: "source from " + p.Addr + " (whole, from an older node)"})
	return nil
}

// ── serving it ───────────────────────────────────────────────────────────────────────────────────────────────────────

func (c *Cluster) handleSourceInfo(rw http.ResponseWriter, r *http.Request, caller ClusterPeer, _ []byte) {
	if !ServePieces {
		http.NotFound(rw, r) // what an older node's mux answers
		return
	}
	if c.Mg.Updater().OfferedSource() == "" {
		core.JsonError(rw, http.StatusNotFound, "no source tree is offered by this node")
		return
	}
	a, err := c.Mg.Updater().Archive()
	if err != nil {
		core.JsonError(rw, http.StatusNotFound, "no source tree is offered by this node: "+err.Error())
		return
	}
	core.WriteJSON(rw, http.StatusOK, SourceInfo{Version: a.Version, Size: int64(len(a.Data)), SHA256: a.SHA256})
}

func (c *Cluster) handleSourceChunk(rw http.ResponseWriter, r *http.Request, caller ClusterPeer, body []byte) {
	var q sourceChunkReq
	if err := json.Unmarshal(body, &q); err != nil {
		core.JsonError(rw, http.StatusBadRequest, "bad request")
		return
	}
	if c.Mg.Updater().OfferedSource() == "" {
		core.JsonError(rw, http.StatusNotFound, "no source tree is offered by this node")
		return
	}
	a, err := c.Mg.Updater().Archive()
	if err != nil {
		core.JsonError(rw, http.StatusNotFound, "no source tree is offered by this node: "+err.Error())
		return
	}
	if a.Version != q.Version || a.SHA256 != q.SHA256 {
		core.JsonError(rw, http.StatusConflict, "this node now offers v"+a.Version+" (sha256 "+a.SHA256[:16]+")")
		return
	}
	if q.Off < 0 || q.N <= 0 || q.N > maxChunk || q.Off+int64(q.N) > int64(len(a.Data)) {
		core.JsonError(rw, http.StatusBadRequest, "a piece outside the archive")
		return
	}
	rw.Header().Set("Content-Type", "application/octet-stream")
	rw.Write(a.Data[q.Off : q.Off+int64(q.N)])
}

// ── for the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

// FetchFromPeers is one round of fetching target from peers, in that order (tests: a peer can be a lossy proxy in front of a node).
func (c *Cluster) FetchFromPeers(ctx context.Context, target string, peers []ClusterPeer) error {
	return c.fetchFrom(ctx, target, peers)
}

// SetFetchTuning sets the piece size, the tries for each piece and the waits (tests), and returns what puts them back.
func SetFetchTuning(chunk, tries int, wait time.Duration) (restore func()) {
	oc, ot, ow, obmin := fetchChunk, fetchTries, fetchRetryWait, fetchBackoffMin
	fetchChunk, fetchTries, fetchRetryWait, fetchBackoffMin = chunk, tries, wait, wait
	return func() { fetchChunk, fetchTries, fetchRetryWait, fetchBackoffMin = oc, ot, ow, obmin }
}

// ServePieces false makes this process answer as a node older than the fetch does: no /cluster/source/info (tests).
var ServePieces = true
