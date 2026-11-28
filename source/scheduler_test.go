package main

import (
	"strings"
	"sync"
	"testing"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

func mustTask(t *testing.T, s core.SchedTask) core.SchedTask {
	t.Helper()
	if s.Name == "" {
		s.Name = "t"
	}
	if s.Action == "" {
		s.Action = "stats_clear"
	}
	if err := s.Validate(); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestScheduleOffsetStaysInTheWindow(t *testing.T) {
	base := time.Date(2026, 10, 17, 12, 0, 0, 0, time.UTC)
	if schedOffset("n1", "a", base, 0) != 0 {
		t.Fatal("no window, but an offset")
	}
	seen := map[time.Duration]bool{}
	for _, n := range []string{"n1", "n2", "n3", "n4", "n5", "n6"} {
		o := schedOffset(n, "a", base, 3600)
		if o < 0 || o > time.Hour {
			t.Fatalf("%s: offset %v is outside the window", n, o)
		}
		if o != schedOffset(n, "a", base, 3600) {
			t.Fatal("the offset changed between calls")
		}
		seen[o] = true
	}
	if len(seen) < 4 {
		t.Fatalf("the nodes were not spread over the window: %v", seen)
	}
}

type schedHarness struct {
	s   *Scheduler
	now time.Time
	mu  sync.Mutex
	ran []string
}

func newHarness(t *testing.T, tasks ...core.SchedTask) *schedHarness {
	h := &schedHarness{now: time.Date(2026, 10, 17, 9, 0, 0, 0, time.UTC)}
	h.s = newScheduler(nil, t.TempDir())
	h.s.now = func() time.Time { h.mu.Lock(); defer h.mu.Unlock(); return h.now }
	h.s.act = func(action, actor string) (string, error) {
		h.mu.Lock()
		h.ran = append(h.ran, action)
		h.mu.Unlock()
		return "done", nil
	}
	h.s.SetTasks(tasks)
	return h
}

func (h *schedHarness) at(tm time.Time) { h.mu.Lock(); h.now = tm; h.mu.Unlock() }
func (h *schedHarness) count() int      { h.mu.Lock(); defer h.mu.Unlock(); return len(h.ran) }

func waitFor(t *testing.T, f func() bool) {
	t.Helper()
	for i := 0; i < 100; i++ {
		if f() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("timed out")
}

func TestSchedulerRunsInsideTheWindowOnceAndCatchesUp(t *testing.T) {
	task := mustTask(t, core.SchedTask{ID: "a", Freq: "daily", At: "12:00", TZ: "UTC", WindowSec: 1800})
	h := newHarness(t, task)
	h.s.Tick("n1") // first sight: nothing before now is owed
	h.at(time.Date(2026, 10, 17, 11, 59, 0, 0, time.UTC))
	h.s.Tick("n1")
	if h.count() != 0 {
		t.Fatal("ran before its time")
	}
	base := time.Date(2026, 10, 17, 12, 0, 0, 0, time.UTC)
	runAt := base.Add(schedOffset("n1", "a", base, 1800))
	h.at(runAt.Add(-time.Second))
	h.s.Tick("n1")
	if h.count() != 0 {
		t.Fatal("ran before its own time in the window")
	}
	h.at(runAt.Add(time.Second))
	h.s.Tick("n1")
	waitFor(t, func() bool { return h.count() == 1 })
	h.at(runAt.Add(10 * time.Second))
	h.s.Tick("n1")
	time.Sleep(50 * time.Millisecond)
	if h.count() != 1 {
		t.Fatalf("ran %d times for one occurrence", h.count())
	}
	st := h.s.Status()
	if len(st.Tasks) != 1 || st.Tasks[0].Last == nil || st.Tasks[0].Next != time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC).Unix() {
		t.Fatalf("status: %+v", st.Tasks)
	}

	// a node that was off comes back inside the window: it runs once
	h2 := newHarness(t, task)
	h2.s.Tick("n1")
	h2.at(base.Add(1700 * time.Second))
	h2.s.Tick("n1")
	waitFor(t, func() bool { return h2.count() == 1 })

	// back after the window: skipped, and the history says so
	h3 := newHarness(t, task)
	h3.s.Tick("n1")
	h3.at(base.Add(3 * time.Hour))
	h3.s.Tick("n1")
	time.Sleep(50 * time.Millisecond)
	if h3.count() != 0 {
		t.Fatal("ran a missed occurrence long after its window")
	}
	hist := h3.s.Status().History
	if len(hist) != 1 || hist[0].Status != "skipped" {
		t.Fatalf("history: %+v", hist)
	}
}

func TestSchedulerOnlyRunsWhereTheTaskIs(t *testing.T) {
	task := mustTask(t, core.SchedTask{ID: "b", Freq: "daily", At: "12:00", TZ: "UTC", Nodes: []string{"ab02"}})
	h := newHarness(t, task)
	h.s.Tick("n1")
	h.at(time.Date(2026, 10, 17, 12, 0, 5, 0, time.UTC))
	h.s.Tick("n1")
	time.Sleep(50 * time.Millisecond)
	if h.count() != 0 {
		t.Fatal("ran on a node that is not one of the task's nodes")
	}
}

func TestSchedulerShellCommand(t *testing.T) {
	h := newHarness(t)
	ok := mustTask(t, core.SchedTask{ID: "s1", Name: "echo", Action: "shell", Command: "echo hello; echo oops >&2", Freq: "daily"})
	slow := mustTask(t, core.SchedTask{ID: "s2", Name: "slow", Action: "shell", Command: "sleep 30", TimeoutSec: 1, Freq: "daily"})
	bad := mustTask(t, core.SchedTask{ID: "s3", Name: "bad", Action: "shell", Command: "exit 3", Freq: "daily"})
	ign := mustTask(t, core.SchedTask{ID: "s4", Name: "ign", Action: "shell", Command: "echo stopped; exit 3", IgnoreExit: true, Freq: "daily"})
	ignSlow := mustTask(t, core.SchedTask{ID: "s5", Name: "ignslow", Action: "shell", Command: "sleep 30", TimeoutSec: 1, IgnoreExit: true, Freq: "daily"})
	h.s.SetTasks([]core.SchedTask{ok, slow, bad, ign, ignSlow})
	idle := func() bool {
		for _, r := range h.s.Status().History {
			if r.Status == "running" {
				return false
			}
		}
		return true
	}
	for _, id := range []string{"s1", "s2", "s3", "s4", "s5"} { // one at a time
		if err := h.s.RunNow(id, "test"); err != nil {
			t.Fatal(err)
		}
		waitFor(t, idle)
	}
	by := map[string]SchedRun{}
	for _, r := range h.s.Status().History {
		by[r.Task] = r
	}
	if by["s1"].Status != "ok" || !strings.Contains(by["s1"].Output, "hello") || !strings.Contains(by["s1"].Output, "oops") {
		t.Errorf("echo: %+v", by["s1"])
	}
	if by["s2"].Status != "failed" || !strings.Contains(by["s2"].Output, "stopped after") {
		t.Errorf("a command over its limit: %+v", by["s2"])
	}
	if by["s3"].Status != "failed" {
		t.Errorf("exit 3: %+v", by["s3"])
	}
	if by["s4"].Status != "ok" || !strings.Contains(by["s4"].Output, "stopped") || !strings.Contains(by["s4"].Output, "exit status 3, ignored") {
		t.Errorf("exit 3 with the status ignored: %+v", by["s4"])
	}
	if by["s5"].Status != "failed" {
		t.Errorf("a command over its limit fails even when the status is ignored: %+v", by["s5"])
	}
}

func TestSchedulerHistorySurvivesARestart(t *testing.T) {
	dir := t.TempDir()
	a := newScheduler(nil, dir)
	a.act = func(string, string) (string, error) { return "x", nil }
	a.SetTasks([]core.SchedTask{mustTask(t, core.SchedTask{ID: "h", Freq: "daily"})})
	if err := a.RunNow("h", "test"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { h := a.Status().History; return len(h) == 1 && h[0].Status == "ok" })
	b := newScheduler(nil, dir)
	if h := b.Status().History; len(h) != 1 || h[0].Task != "h" {
		t.Fatalf("history after a restart: %+v", h)
	}
}

func TestScheduleSurvivesConfigSave(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.DNS.Schedule = []core.SchedTask{{Name: "n", Action: "stats_clear", Freq: "daily", At: "03:00"}}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	if dc.DNS.Schedule[0].ID == "" {
		t.Fatal("no id given")
	}
	sh := cluster.SharedOf(dc)
	if len(sh.DNS.Schedule) != 1 {
		t.Fatal("the schedule is not replicated")
	}
	h1 := sh.Hash()
	dc.DNS.Schedule[0].Name = "changed"
	if cluster.SharedOf(dc).Hash() == h1 {
		t.Fatal("a change of the schedule does not change the shared hash")
	}
	c := cluster.CloneDNS(dc.DNS)
	c = ownPoolFrom(dc.DNS)
	if c.Schedule != nil || dc.DNS.Schedule == nil {
		t.Fatal("a gateway's own pool must not carry the schedule")
	}
	if dc.DNS.Live().Schedule != nil {
		t.Fatal("the live pool settings must not carry the schedule (a change would restart the pool)")
	}
}

func TestScheduleSetAndDeleteThroughMgmt(t *testing.T) {
	mg := newPowerMgmt(t)
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{}
	if err := dc.Save(mg.confPath); err != nil {
		t.Fatal(err)
	}
	task, err := mg.SchedSet(core.SchedTask{Name: "nightly", Action: "stats_clear", Freq: "daily", At: "03:00"}, "test")
	if err != nil || task.ID == "" {
		t.Fatalf("add: %+v %v", task, err)
	}
	got, _, _ := mg.LiveConfig()
	if len(got.DNS.Schedule) != 1 || got.DNS.Schedule[0].Name != "nightly" {
		t.Fatalf("not saved: %+v", got.DNS.Schedule)
	}
	task.At = "04:30"
	if _, err := mg.SchedSet(task, "test"); err != nil {
		t.Fatal(err)
	}
	got, _, _ = mg.LiveConfig()
	if len(got.DNS.Schedule) != 1 || got.DNS.Schedule[0].At != "04:30:00" {
		t.Fatalf("not replaced: %+v", got.DNS.Schedule)
	}
	if _, err := mg.SchedSet(core.SchedTask{Name: "NIGHTLY", Action: "stats_clear", Freq: "daily"}, "test"); err == nil {
		t.Fatal("a second task with the same name was accepted")
	}
	if err := mg.SchedDel("nope", "test"); err == nil {
		t.Fatal("deleting a task that is not there did not fail")
	}
	if err := mg.SchedDel(task.ID, "test"); err != nil {
		t.Fatal(err)
	}
	got, _, _ = mg.LiveConfig()
	if len(got.DNS.Schedule) != 0 {
		t.Fatalf("not deleted: %+v", got.DNS.Schedule)
	}
}

func TestSchedEnvHasTheUsualPaths(t *testing.T) {
	env := schedEnv([]string{"PATH=/opt/x/bin", "LANG=C"}, "job")
	m := map[string]string{}
	for _, e := range env {
		if i := strings.IndexByte(e, '='); i > 0 {
			m[e[:i]] = e[i+1:]
		}
	}
	for _, p := range []string{"/opt/x/bin", "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"} {
		if !strings.Contains(":"+m["PATH"]+":", ":"+p+":") {
			t.Errorf("PATH %q lacks %s", m["PATH"], p)
		}
	}
	if m["HOME"] != "/root" || m["LANG"] != "C" {
		t.Errorf("env %v", m)
	}
	if got := schedEnv(nil, "job"); len(got) < 2 {
		t.Errorf("empty base: %v", got)
	}
}

func TestOverlappingTasksAreStaggered(t *testing.T) {
	s := newScheduler(nil, t.TempDir())
	var l []core.SchedTask
	for i, n := range []string{"a", "b", "c", "d", "e", "f"} {
		x := mustTask(t, core.SchedTask{ID: "aa0" + string(rune('0'+i)), Name: n, Action: "stats_clear", Freq: "daily", At: "01:00", Until: "02:00"})
		l = append(l, x)
	}
	fixed := mustTask(t, core.SchedTask{ID: "aa10", Name: "fixed", Action: "stats_clear", Freq: "daily", At: "01:30"})
	l = append(l, fixed)
	s.SetTasks(l)
	base := time.Date(2026, 11, 3, 1, 0, 0, 0, time.UTC)
	for _, node := range []string{"ab01", "ab02"} {
		s.mu.Lock()
		var at []int64
		for _, x := range l {
			b := base
			if x.WindowSec == 0 {
				b = base.Add(30 * time.Minute)
			}
			at = append(at, b.Add(s.runOffset(node, x, b)).Unix())
			if again := b.Add(s.runOffset(node, x, b)).Unix(); again != at[len(at)-1] {
				t.Fatal("not stable")
			}
			if o := s.runOffset(node, x, b); x.WindowSec > 0 && (o < 0 || o > time.Duration(x.WindowSec)*time.Second) {
				t.Fatalf("outside the window: %v", o)
			}
		}
		s.mu.Unlock()
		for i := range at {
			for j := i + 1; j < len(at); j++ {
				if d := at[i] - at[j]; d < int64(schedStagger/time.Second) && d > -int64(schedStagger/time.Second) {
					t.Errorf("node %s: tasks %d and %d start %d s apart (under the stagger)", node, i, j, d)
				}
			}
		}
	}
}

func TestSchedulerRunsOneJobAtATime(t *testing.T) {
	a := mustTask(t, core.SchedTask{ID: "a1", Name: "a", Action: "stats_clear", Freq: "daily", At: "12:00"})
	b := mustTask(t, core.SchedTask{ID: "a2", Name: "b", Action: "node_pause", Freq: "daily", At: "12:00"})
	h := newHarness(t, a, b)
	release := make(chan struct{})
	h.s.act = func(action, actor string) (string, error) {
		h.mu.Lock()
		h.ran = append(h.ran, action)
		h.mu.Unlock()
		if action == "stats_clear" {
			<-release
		}
		return "done", nil
	}
	h.s.Tick("n1")
	h.at(time.Date(2026, 10, 17, 12, 0, 2, 0, time.UTC))
	h.s.Tick("n1")
	waitFor(t, func() bool { return h.count() == 1 })
	time.Sleep(100 * time.Millisecond)
	if h.count() != 1 {
		t.Fatal("the second job started while the first was running")
	}
	if st := h.s.Status(); !st.Tasks[1].Queued {
		t.Fatalf("the second job should show as waiting: %+v", st.Tasks[1])
	}
	if err := h.s.RunNow("a2", "me"); err == nil {
		t.Fatal("Run now must not start a second job")
	}
	h.s.Tick("n1") // still running: still waits
	time.Sleep(50 * time.Millisecond)
	if h.count() != 1 {
		t.Fatal("started during the first job")
	}
	close(release)
	waitFor(t, func() bool { return h.count() == 2 })
	waitFor(t, func() bool {
		for _, r := range h.s.Status().History {
			if r.Status == "running" {
				return false
			}
		}
		return true
	})
	if h.s.Status().Tasks[1].Queued {
		t.Fatal("still queued after it ran")
	}
}

// With auto-update on, the online update task is for one node of a cluster; alone, or with auto-update off, it is not asked.
func TestOnlineUpdateNeedsOneNode(t *testing.T) {
	every := core.SchedTask{Action: "update_online"}
	one := core.SchedTask{Action: "update_online", Nodes: []string{"a"}}
	two := core.SchedTask{Action: "update_online", Nodes: []string{"a", "b"}}
	other := core.SchedTask{Action: "stats_clear"}
	for _, c := range []struct {
		t       core.SchedTask
		auto    bool
		cluster bool
		want    bool
	}{
		{every, true, true, true}, {two, true, true, true}, {one, true, true, false},
		{every, false, true, false}, {every, true, false, false}, {other, true, true, false},
	} {
		if got := onlineUpdateNeedsOneNode(c.t, c.auto, c.cluster); got != c.want {
			t.Errorf("%+v auto=%v cluster=%v: got %v", c.t, c.auto, c.cluster, got)
		}
	}
	mg := newPowerMgmt(t)
	if st := mg.sched.Status(); st.AutoUpdate != mg.upd.Intent().AutoAll {
		t.Errorf("status says auto-update %v, the intent %v", st.AutoUpdate, mg.upd.Intent().AutoAll)
	}
}
