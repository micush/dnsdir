package core

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func mustTask(t *testing.T, s SchedTask) SchedTask {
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

func dates(l []time.Time) string {
	var p []string
	for _, x := range l {
		p = append(p, x.Format("01-02 15:04"))
	}
	return strings.Join(p, ",")
}

func TestScheduleThirdSaturday(t *testing.T) {
	task := mustTask(t, SchedTask{Freq: "monthly", Nth: 3, Weekday: 6, At: "12:00", TZ: "UTC"})
	got := dates(task.bases(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 31, 23, 0, 0, 0, time.UTC)))
	want := "01-17 12:00,02-21 12:00,03-21 12:00,04-18 12:00,05-16 12:00,06-20 12:00,07-18 12:00,08-15 12:00,09-19 12:00,10-17 12:00,11-21 12:00,12-19 12:00"
	if got != want {
		t.Fatalf("3rd Saturdays:\n got %s\nwant %s", got, want)
	}
	if n := task.next(time.Date(2026, 10, 16, 10, 0, 0, 0, time.UTC)); n.Format("2006-01-02 15:04") != "2026-10-17 12:00" {
		t.Fatalf("next: %v", n)
	}
}

func TestScheduleKinds(t *testing.T) {
	utc := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	cases := []struct {
		name string
		task SchedTask
		from time.Time
		to   time.Time
		want string
	}{
		{"last day, Feb clamp for the 31st", SchedTask{Freq: "monthly", Day: 31, At: "01:00", TZ: "UTC"}, utc(2026, 1, 1), utc(2026, 4, 1), "01-31 01:00,02-28 01:00,03-31 01:00"},
		{"last day of the month", SchedTask{Freq: "monthly", Day: -1, At: "01:00", TZ: "UTC"}, utc(2028, 2, 1), utc(2028, 3, 5), "02-29 01:00"},
		{"last Friday", SchedTask{Freq: "monthly", Nth: -1, Weekday: 5, At: "23:30", TZ: "UTC"}, utc(2026, 10, 1), utc(2026, 12, 31), "10-30 23:30,11-27 23:30,12-25 23:30"},
		{"every other month", SchedTask{Freq: "monthly", Every: 2, Day: 1, At: "00:00", TZ: "UTC"}, utc(2026, 1, 1), utc(2026, 7, 1), "01-01 00:00,03-01 00:00,05-01 00:00,07-01 00:00"},
		{"weekly Mon and Thu", SchedTask{Freq: "weekly", Days: []int{4, 1}, At: "06:00", TZ: "UTC"}, utc(2026, 10, 12), utc(2026, 10, 23), "10-12 06:00,10-15 06:00,10-19 06:00,10-22 06:00"},
		{"every 2 weeks, Monday", SchedTask{Freq: "weekly", Every: 2, Days: []int{1}, At: "06:00", TZ: "UTC"}, utc(2026, 10, 1), utc(2026, 11, 10), "10-05 06:00,10-19 06:00,11-02 06:00"},
		{"every 3 days", SchedTask{Freq: "daily", Every: 3, At: "02:00", TZ: "UTC"}, utc(2026, 10, 1), utc(2026, 10, 11), "10-01 02:00,10-04 02:00,10-07 02:00,10-10 02:00"},
		{"yearly 3rd Sunday of March", SchedTask{Freq: "yearly", Month: 3, Nth: 3, Weekday: 0, At: "04:00", TZ: "UTC"}, utc(2026, 1, 1), utc(2028, 12, 31), "03-15 04:00,03-21 04:00,03-19 04:00"},
		{"hourly at minute 15", SchedTask{Freq: "hourly", At: "00:15:00"}, time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 10, 1, 3, 0, 0, 0, time.UTC), "10-01 00:15,10-01 01:15,10-01 02:15"},
		{"every 6 hours", SchedTask{Freq: "hourly", Every: 6, At: "00:00:00"}, time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 10, 1, 13, 0, 0, 0, time.UTC), "10-01 00:00,10-01 06:00,10-01 12:00"},
	}
	for _, c := range cases {
		task := mustTask(t, c.task)
		bs := task.bases(c.from, c.to)
		for i := range bs {
			bs[i] = bs[i].UTC()
		}
		if got := dates(bs); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestScheduleValidation(t *testing.T) {
	bad := []SchedTask{
		{Name: "", Action: "stats_clear", Freq: "daily"},
		{Name: "x", Action: "rm -rf", Freq: "daily"},
		{Name: "x", Action: "shell", Freq: "daily"},
		{Name: "x", Action: "stats_clear", Freq: "fortnightly"},
		{Name: "x", Action: "stats_clear", Freq: "daily", At: "25:00"},
		{Name: "x", Action: "stats_clear", Freq: "weekly"},
		{Name: "x", Action: "stats_clear", Freq: "weekly", Days: []int{7}},
		{Name: "x", Action: "stats_clear", Freq: "monthly", Day: 32},
		{Name: "x", Action: "stats_clear", Freq: "monthly", Nth: 5, Weekday: 1},
		{Name: "x", Action: "stats_clear", Freq: "yearly"},
		{Name: "x", Action: "stats_clear", Freq: "daily", WindowSec: -1},
		{Name: "x", Action: "stats_clear", Freq: "daily", Every: 400},
	}
	for i, b := range bad {
		if err := b.Validate(); err == nil {
			t.Errorf("case %d accepted: %+v", i, b)
		}
	}
	l := []SchedTask{{Name: "A", Action: "stats_clear", Freq: "daily"}, {Name: "a", Action: "stats_clear", Freq: "daily"}}
	if err := ValidateSchedule(l); err == nil {
		t.Error("two tasks with one name accepted")
	}
	// a copy compares equal after validation, whatever the other frequencies' fields held
	x := SchedTask{Name: "x", Action: "stats_clear", Freq: "daily", Days: []int{1}, Day: 5, Month: 3, Command: "ls"}
	if err := x.Validate(); err != nil || x.Days != nil || x.Day != 0 || x.Month != 0 || x.Command != "" {
		t.Errorf("fields of other kinds kept: %+v %v", x, err)
	}
}

func TestScheduleDescribe(t *testing.T) {
	task := mustTask(t, SchedTask{Freq: "monthly", Nth: 3, Weekday: 6, At: "12:00", WindowSec: 5400})
	if got := task.Describe(); got != "every month, the 3rd Saturday at 12:00 UTC, within 1h 30m" {
		t.Fatalf("%q", got)
	}
}

func TestMultipleOrdinalsAndWeekdaysWithAWindow(t *testing.T) {
	utc := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	task := mustTask(t, SchedTask{Freq: "monthly", Nths: []int{3, 2}, Weekdays: []int{6, 0}, At: "01:00", Until: "10:00", TZ: "UTC"})
	if task.WindowSec != 9*3600 {
		t.Fatalf("window %d", task.WindowSec)
	}
	var got []string
	for _, b := range task.bases(utc(2026, 11, 1), utc(2026, 11, 30).Add(24*time.Hour-time.Second)) {
		got = append(got, b.Format("01-02 15:04"))
	}
	// November 2026: Sundays 1,8,15,22,29 and Saturdays 7,14,21,28 → the candidates are Sun 8, Sat 14, Sun 15, Sat 21,
	// but the task runs once a month, on the first of them.
	if want := "11-08 01:00"; strings.Join(got, ",") != want {
		t.Fatalf("got %v want %s", got, want)
	}
	if d := task.Describe(); d != "every month, the 2nd or 3rd Sunday or Saturday between 01:00 and 10:00 UTC" && !strings.Contains(d, "between 01:00 and 10:00") {
		t.Fatal(d)
	}
	old := mustTask(t, SchedTask{Freq: "monthly", Nth: 3, Weekday: 6, At: "12:00"})
	if len(old.Nths) != 1 || old.Nth != 0 || old.Weekdays[0] != 6 {
		t.Fatalf("not folded: %+v", old)
	}
	if err := (&SchedTask{Name: "x", Action: "stats_clear", Freq: "monthly", Nths: []int{2}}).Validate(); err == nil {
		t.Fatal("weekday required")
	}
	wrap := mustTask(t, SchedTask{Freq: "daily", At: "22:00", Until: "02:00"})
	if wrap.WindowSec != 4*3600 {
		t.Fatalf("wrap %d", wrap.WindowSec)
	}
}

func TestEachDayRunsOnEveryMatchingDay(t *testing.T) {
	utc := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	task := mustTask(t, SchedTask{Freq: "monthly", Nths: []int{2, 3}, Weekdays: []int{6, 0}, At: "01:00", EachDay: true})
	var got []string
	for _, b := range task.bases(utc(2026, 10, 1), utc(2026, 10, 31).Add(24*time.Hour-time.Second)) {
		got = append(got, b.Format("01-02"))
	}
	if want := "10-10,10-11,10-17,10-18"; strings.Join(got, ",") != want {
		t.Fatalf("got %v want %s", got, want)
	}
	if d := task.Describe(); !strings.Contains(d, "each of the 2nd or 3rd Sunday or Saturdays") {
		t.Fatal(d)
	}
	first := mustTask(t, SchedTask{Freq: "monthly", Nths: []int{2, 3}, Weekdays: []int{6, 0}, At: "01:00"})
	if d := first.Describe(); !strings.Contains(d, "the first of the 2nd or 3rd") {
		t.Fatal(d)
	}
	plain := mustTask(t, SchedTask{Freq: "daily", At: "01:00", EachDay: true})
	if plain.EachDay {
		t.Fatal("each_day kept on a daily task")
	}
}

func TestOnceRunsOnlyOnItsDate(t *testing.T) {
	utc := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	task := mustTask(t, SchedTask{Freq: "once", Date: "2026-11-14", At: "03:30", Until: "05:00", Every: 1, Days: []int{1}})
	var got []string
	for _, b := range task.bases(utc(2026, 1, 1), utc(2027, 12, 31)) {
		got = append(got, b.Format("2006-01-02 15:04"))
	}
	if strings.Join(got, ",") != "2026-11-14 03:30" {
		t.Fatalf("got %v", got)
	}
	if task.WindowSec != 90*60 || task.Every != 0 || len(task.Days) != 0 {
		t.Fatalf("%+v", task)
	}
	if d := task.Describe(); d != "once on 2026-11-14 between 03:30 and 05:00 UTC" {
		t.Fatal(d)
	}
	if n := task.next(utc(2026, 11, 14).Add(4 * time.Hour)); !n.IsZero() {
		t.Fatalf("runs again at %v", n)
	}
	if err := (&SchedTask{Name: "x", Action: "stats_clear", Freq: "once"}).Validate(); err == nil {
		t.Fatal("date required")
	}
	if err := (&SchedTask{Name: "x", Action: "stats_clear", Freq: "once", Date: "2026-13-40"}).Validate(); err == nil {
		t.Fatal("bad date accepted")
	}
	daily := mustTask(t, SchedTask{Freq: "daily", Date: "2026-11-14"})
	if daily.Date != "" {
		t.Fatal("date kept on a daily task")
	}
}

// An hourly task can have a To minute: the window is from the At minute to it, never more than 59 minutes, and the
// next hour when To is earlier than At.
func TestHourlyToMinute(t *testing.T) {
	a := mustTask(t, SchedTask{Freq: "hourly", At: "00:10:00", Until: "00:40"})
	if a.WindowSec != 30*60 || a.Until != "00:40" {
		t.Fatalf("10 to 40: window %d until %q", a.WindowSec, a.Until)
	}
	b := mustTask(t, SchedTask{Freq: "hourly", At: "00:50:00", Until: "00:05"})
	if b.WindowSec != 15*60 {
		t.Fatalf("50 to 05 wraps to the next hour: window %d", b.WindowSec)
	}
	c := mustTask(t, SchedTask{Freq: "hourly", At: "00:00:00", Until: "07:59"}) // only the minute counts
	if c.WindowSec != 59*60 || c.Until != "00:59" {
		t.Fatalf("59 minutes: window %d until %q", c.WindowSec, c.Until)
	}
	if !strings.Contains(a.Describe(), "between minute 10 and minute 40") {
		t.Fatalf("describe: %q", a.Describe())
	}
	d := SchedTask{ID: "x", Name: "n", Action: "stats_clear", Freq: "hourly", At: "00:10:00", Until: "00:10"}
	if err := d.Validate(); err == nil {
		t.Fatal("To equal to At on an hourly task must be refused (it would be a 60 minute window)")
	}
}

// PickDay: every node runs the task once a month, on one of the matching days, and the nodes do not all pick the same.
func TestPickDayPerNode(t *testing.T) {
	task := mustTask(t, SchedTask{ID: "pk1", Freq: "monthly", Nths: []int{1, 2, 3, 4}, Weekdays: []int{0, 6}, At: "09:00", Until: "12:00", PickDay: true})
	from, to := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 3, 31, 0, 0, 0, 0, time.UTC)
	all := map[string]bool{}
	for _, b := range task.bases(from, to) {
		all[b.Format("2006-01-02")] = true
	}
	days := map[string]bool{}
	for _, node := range []string{"n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"} {
		perMonth := map[string]int{}
		for _, b := range task.BasesFor(node, from, to) {
			if !all[b.Format("2006-01-02")] {
				t.Fatalf("%s: %v is not one of the matching days", node, b)
			}
			perMonth[b.Format("2006-01")]++
			days[b.Format("2006-01-02")] = true
		}
		if len(perMonth) != 6 {
			t.Fatalf("%s: runs in %d months, want 6: %v", node, len(perMonth), perMonth)
		}
		for m, n := range perMonth {
			if n != 1 {
				t.Fatalf("%s: %d runs in %s, want one", node, n, m)
			}
		}
		again := task.BasesFor(node, from, to)
		first := task.BasesFor(node, from, to)
		if len(again) != len(first) || again[0] != first[0] {
			t.Fatal("the choice is not stable")
		}
	}
	if len(days) < 6 {
		t.Fatalf("8 nodes over 6 months picked only %d different days", len(days))
	}
	if n := task.NextFor("n1", time.Date(2026, 10, 17, 20, 0, 0, 0, time.UTC)); n.IsZero() || !all[n.Format("2006-01-02")] {
		t.Fatalf("nextFor: %v", n)
	}
	if !strings.Contains(task.Describe(), "one day per node out of the 1st, 2nd, 3rd or 4th Sunday or Saturdays") {
		t.Fatalf("describe: %q", task.Describe())
	}
	both := SchedTask{ID: "x", Name: "n", Action: "stats_clear", Freq: "monthly", Nths: []int{1}, Weekdays: []int{0, 6}, EachDay: true, PickDay: true}
	if err := both.Validate(); err == nil {
		t.Fatal("each_day and pick_day together must be refused")
	}
	daily := mustTask(t, SchedTask{Freq: "daily", PickDay: true})
	if daily.PickDay {
		t.Fatal("pick_day kept on a daily task")
	}
}

func TestMonthsLimitATask(t *testing.T) {
	task := mustTask(t, SchedTask{ID: "mo1", Freq: "monthly", Nths: []int{2, 3}, Weekdays: []int{0, 6}, At: "01:00", Until: "06:00", EachDay: true, Months: []int{10, 4, 4, 5, 6, 7, 8, 9}})
	if want := []int{4, 5, 6, 7, 8, 9, 10}; fmt.Sprint(task.Months) != fmt.Sprint(want) {
		t.Fatalf("months %v, want %v", task.Months, want)
	}
	if d := task.Describe(); !strings.Contains(d, "April to October") {
		t.Fatalf("describe %q lacks the months", d)
	}
	n := 0
	for _, b := range task.bases(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)) {
		if m := b.Month(); m < 4 || m > 10 {
			t.Fatalf("runs in %v", b)
		}
		n++
	}
	if n != 7*4 {
		t.Fatalf("%d runs, want 28 (4 days a month for 7 months)", n)
	}
	all := mustTask(t, SchedTask{ID: "mo2", Freq: "daily", At: "01:00", Months: []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}})
	if all.Months != nil {
		t.Fatalf("all twelve should clear: %v", all.Months)
	}
	if one := mustTask(t, SchedTask{ID: "mo3", Freq: "hourly", At: "00:05", Months: []int{3}}); one.Months != nil {
		t.Fatalf("hourly keeps months: %v", one.Months)
	}
	bad := SchedTask{ID: "mo4", Freq: "daily", At: "01:00", Months: []int{13}}
	if bad.Validate() == nil {
		t.Fatal("month 13 accepted")
	}
}
