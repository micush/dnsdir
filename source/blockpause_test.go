package main

import (
	"sync/atomic"
	"testing"
	"time"

	"dnsdir/internal/core"
)

func pausedTestManager() *core.BlockManager {
	m := core.NewBlockManager(".", "node")
	m.Snap.Store(&core.BlockSnap{Names: map[string]uint8{"ads.example.com": 1}, Keys: []string{"k"}, Hits: []*atomic.Int64{new(atomic.Int64)}})
	return m
}

func TestBlockPauseNodeFlushesCacheOnPauseAndResume(t *testing.T) {
	m := &Mgmt{}
	cleared := 0
	m.clearFn = func() int { cleared++; return 7 }
	old := core.TheBlocks.Swap(nil)
	defer core.TheBlocks.Store(old)
	if _, err := m.blockPauseNode(true, time.Hour, "t"); err == nil {
		t.Fatal("no error without a block manager")
	}
	bm := pausedTestManager()
	core.TheBlocks.Store(bm)
	r, err := m.blockPauseNode(true, time.Hour, "t")
	if err != nil || r.Cleared != 7 || cleared != 1 || r.PausedUntil == 0 || !bm.Paused() {
		t.Fatalf("pause: %+v %v flushes=%d", r, err, cleared)
	}
	r, err = m.blockPauseNode(false, 0, "t")
	if err != nil || r.Cleared != 7 || cleared != 2 || bm.Paused() {
		t.Fatalf("resume: %+v %v flushes=%d", r, err, cleared)
	}
	if _, err = m.blockPauseNode(false, 0, "t"); err != nil || cleared != 2 {
		t.Errorf("resuming when not paused flushed (%d) or failed: %v", cleared, err)
	}
}
