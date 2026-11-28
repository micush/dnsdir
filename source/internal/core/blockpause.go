package core

import (
	"errors"
	"time"
)

// Pausing the block lists: for a while no name is refused because a block list has it (policy rows that block are not
// touched).  The pause is held in memory on each node, so a restart puts blocking back, and it ends by itself.
// Starting and ending it empties the node's answer cache.

const (
	blockPauseDefault = time.Hour
	blockPauseMax     = 24 * time.Hour
)

// Paused says the lists are not blocking right now.
func (m *BlockManager) Paused() bool {
	u := m.pausedUntil.Load()
	return u != 0 && time.Now().Unix() < u
}

// PausedUntil is when blocking comes back, or the zero time when it is not paused.
func (m *BlockManager) PausedUntil() time.Time {
	if !m.Paused() {
		return time.Time{}
	}
	return time.Unix(m.pausedUntil.Load(), 0)
}

// Pause stops the lists blocking for d (a new pause replaces a running one) and calls onEnd when it runs out (not when Resume ends it).
func (m *BlockManager) Pause(d time.Duration, onEnd func()) time.Time {
	until := time.Now().Add(d).Truncate(time.Second)
	m.pauseMu.Lock()
	defer m.pauseMu.Unlock()
	if m.pauseTimer != nil {
		m.pauseTimer.Stop()
	}
	m.pausedUntil.Store(until.Unix())
	var t *time.Timer
	t = time.AfterFunc(time.Until(until), func() {
		m.pauseMu.Lock()
		current := m.pauseTimer == t
		if current {
			m.pauseTimer = nil
			m.pausedUntil.Store(0)
		}
		m.pauseMu.Unlock()
		if current && onEnd != nil {
			onEnd()
		}
	})
	m.pauseTimer = t
	return until
}

// Resume puts blocking back now, and says whether it was paused.
func (m *BlockManager) Resume() bool {
	m.pauseMu.Lock()
	defer m.pauseMu.Unlock()
	if m.pauseTimer != nil {
		m.pauseTimer.Stop()
		m.pauseTimer = nil
	}
	was := m.pausedUntil.Swap(0) != 0
	return was
}

// BlockPauseResult is what a node says after a pause or a resume.
type BlockPauseResult struct {
	PausedUntil int64 `json:"paused_until,omitempty"`
	Cleared     int   `json:"cleared"` // cached answers dropped on the node
}

// blockPauseSeconds checks the length of a pause asked for (0: the default hour).
func BlockPauseSeconds(sec int) (time.Duration, error) {
	if sec == 0 {
		return blockPauseDefault, nil
	}
	d := time.Duration(sec) * time.Second
	if d < 0 || d > blockPauseMax {
		return 0, errors.New("a pause is 1 second to 24 hours")
	}
	return d, nil
}

// blockPauseText is a sentence for the command line.
func BlockPauseText(until int64) string {
	if until == 0 {
		return "blocking is on"
	}
	return "blocking is paused until " + time.Unix(until, 0).Format("15:04:05")
}
