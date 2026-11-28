package core

import (
	"sync/atomic"
	"testing"
	"time"
)

func pausedTestManager() *BlockManager {
	m := NewBlockManager(".", "node")
	m.Snap.Store(&BlockSnap{Names: map[string]uint8{"ads.example.com": 1}, Keys: []string{"k"}, Hits: []*atomic.Int64{new(atomic.Int64)}})
	return m
}

func TestBlockPauseStopsLookupAndResumeRestoresIt(t *testing.T) {
	m := pausedTestManager()
	if _, ok := m.Lookup("x.ads.example.com"); !ok {
		t.Fatal("a listed name is not blocked before a pause")
	}
	until := m.Pause(time.Hour, nil)
	if !m.Paused() || m.PausedUntil().IsZero() || time.Until(until) < 59*time.Minute {
		t.Fatalf("not paused for an hour: %v", until)
	}
	if _, ok := m.Lookup("ads.example.com"); ok {
		t.Error("a name is blocked while paused")
	}
	if m.Report().PausedUntil != until.Unix() {
		t.Error("the report does not say when the pause ends")
	}
	if !m.Resume() {
		t.Error("Resume said it was not paused")
	}
	if _, ok := m.Lookup("ads.example.com"); !ok || m.Paused() || m.Report().PausedUntil != 0 {
		t.Error("blocking did not come back on Resume")
	}
	if m.Resume() {
		t.Error("a second Resume said it was paused")
	}
}

func TestBlockPauseEndsByItselfAndCallsBack(t *testing.T) {
	m := pausedTestManager()
	done := make(chan struct{})
	m.Pause(50*time.Millisecond, func() { close(done) })
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("the pause did not end")
	}
	if m.Paused() {
		t.Error("still paused after the end")
	}
}

func TestBlockPauseReplacedAndResumedDoNotCallBack(t *testing.T) {
	m := pausedTestManager()
	var ended atomic.Int32
	m.Pause(50*time.Millisecond, func() { ended.Add(1) })
	m.Pause(time.Hour, func() { ended.Add(1) }) // replaces the first: its end must not fire
	time.Sleep(200 * time.Millisecond)
	if ended.Load() != 0 || !m.Paused() {
		t.Fatalf("a replaced pause fired (%d) or ended the new one", ended.Load())
	}
	m.Resume()
	m.Pause(50*time.Millisecond, func() { ended.Add(1) })
	m.Resume()
	time.Sleep(200 * time.Millisecond)
	if ended.Load() != 0 {
		t.Errorf("Resume still called the end callback (%d)", ended.Load())
	}
}

func TestBlockPauseSeconds(t *testing.T) {
	if d, err := BlockPauseSeconds(0); err != nil || d != time.Hour {
		t.Errorf("default = %v, %v", d, err)
	}
	if _, err := BlockPauseSeconds(-1); err == nil {
		t.Error("negative accepted")
	}
	if _, err := BlockPauseSeconds(86401); err == nil {
		t.Error("more than a day accepted")
	}
}
