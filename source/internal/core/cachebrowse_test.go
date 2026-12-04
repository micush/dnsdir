package core

import (
	"fmt"
	"testing"
	"time"
)

// putName caches an answer for name with one A record.
func putName(t testing.TB, c *RespCache, name string, ttl uint32) string {
	t.Helper()
	q := []byte{0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0}
	start := 0
	for i := 0; i <= len(name); i++ {
		if i == len(name) || name[i] == '.' {
			if i > start {
				q = append(q, byte(i-start))
				q = append(q, name[start:i]...)
			}
			start = i + 1
		}
	}
	q = append(q, 0, 0, 1, 0, 1)
	r := append([]byte(nil), q...)
	r[2], r[3], r[7] = 0x81, 0x80, 1
	r = append(r, 0xC0, 12, 0, 1, 0, 1, byte(ttl>>24), byte(ttl>>16), byte(ttl>>8), byte(ttl), 0, 4, 192, 0, 2, 10)
	var qi qinfo
	parseQuestion(q, &qi)
	key := qi.name() + "|1|1|1|512|"
	c.Put(key, r)
	return key
}

func labelsOf(l CacheListing) string {
	s := ""
	for _, f := range l.Folders {
		s += fmt.Sprintf("%s:%d ", f.Label, f.Count)
	}
	return s
}

func TestCacheListTreeAndDetail(t *testing.T) {
	c := newRespCache(100000, 3600)
	now := time.Now()
	c.now = func() time.Time { return now }
	for _, n := range []string{"example.com", "www.example.com", "a.www.example.com", "notexample.com", "example.net"} {
		putName(t, c, n, 300)
	}
	putName(t, c, "gone.example.com", 20)
	now = now.Add(100 * time.Second)

	top, err := c.List("", "", 0)
	if err != nil || labelsOf(top) != "com:4 net:1 " {
		t.Fatalf("top = %q, %v (an expired answer must not count)", labelsOf(top), err)
	}
	l, _ := c.List(CacheDir("example.com"), "", 0)
	if labelsOf(l) != "www:2 " || len(l.Entries) != 1 {
		t.Fatalf("example.com = %q, %d entries", labelsOf(l), len(l.Entries))
	}
	d, ok := c.Detail(l.Entries[0].ID)
	if !ok || d.Name != "example.com" || d.Type != "A" || d.Rcode != "NOERROR" || d.Expires != 200 || d.Life != 300 || d.Flags != "RD" {
		t.Fatalf("detail = %+v %v", d, ok)
	}
	if len(d.Records) != 1 || d.Records[0].Data != "192.0.2.10" || d.Records[0].TTL != 200 || d.Records[0].Section != "answer" {
		t.Fatalf("records = %+v", d.Records)
	}
	if got, _ := c.List("", "www", 0); labelsOf(got) != "com:2 " {
		t.Fatalf("find = %q", labelsOf(got))
	}
	if got, _ := c.List("", "", 1); len(got.Folders) != 1 || got.MoreFolders != 1 {
		t.Fatalf("limit = %+v", got)
	}
}

func TestCacheRemove(t *testing.T) {
	c := newRespCache(100000, 3600)
	keys := map[string]string{}
	for _, n := range []string{"example.com", "www.example.com", "a.www.example.com", "notexample.com", "example.net"} {
		keys[n] = putName(t, c, n, 300)
	}
	if n := c.Remove([]CacheTarget{{ID: cacheEnc(keys["example.net"])}}); n != 1 || c.Len() != 4 {
		t.Fatalf("one entry: %d, %d left", n, c.Len())
	}
	// a folder and something inside it: counted once, and a name that only ends the same way stays
	if n := c.Remove([]CacheTarget{{Dir: CacheDir("example.com")}, {Dir: CacheDir("www.example.com")}}); n != 3 || c.Len() != 1 {
		t.Fatalf("folder: %d, %d left", n, c.Len())
	}
	if n := c.Remove([]CacheTarget{{All: true}}); n != 1 || c.Len() != 0 || c.Bytes() != 0 {
		t.Fatalf("all: %d, %d left, %d bytes", n, c.Len(), c.Bytes())
	}
}

func TestCacheTargetsMustSayWhat(t *testing.T) {
	for _, bad := range [][]CacheTarget{nil, {{}}, {{Pool: 1}}, {{Dir: CacheDir(".")}}, {{Dir: "!!"}}, {{ID: "x", All: true}}, {{Pool: -2, All: true}}, make([]CacheTarget, CacheDeleteMax+1)} {
		if CheckCacheTargets(bad) == nil {
			t.Errorf("%.80v was accepted", bad)
		}
	}
	if err := CheckCacheTargets([]CacheTarget{{Pool: -1, Dir: CacheDir("Example.COM.")}}); err != nil {
		t.Error(err)
	}
}

func TestCacheListOddNames(t *testing.T) {
	c := newRespCache(100, 3600)
	putName(t, c, "a|b\x01\xff.test", 300)
	l, _ := c.List(CacheDir("test"), "", 0)
	if len(l.Folders) != 1 || l.Folders[0].Label != `a|b\001\255` {
		t.Fatalf("folders = %+v", l.Folders)
	}
	if n := c.Remove([]CacheTarget{{Dir: l.Folders[0].Dir}}); n != 1 {
		t.Fatalf("removed %d", n)
	}
}

func BenchmarkCacheListMillion(b *testing.B) {
	c := newRespCache(1000000, 3600)
	for i := range 1000000 {
		putName(b, c, fmt.Sprintf("host%d.zone%d.example", i, i%5000), 3600)
	}
	b.ResetTimer()
	for range b.N {
		c.List("", "", 0)
	}
	b.ReportMetric(float64(c.Len()), "entries")
}

// A walk and a delete next to a busy cache (run with -race).
func TestCacheBrowseWhileInUse(t *testing.T) {
	c := newRespCache(100000, 3600)
	for i := range 3000 {
		putName(t, c, fmt.Sprintf("h%d.example.com", i), 300)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := range 3000 {
			putName(t, c, fmt.Sprintf("h%d.example.com", i), 300)
		}
	}()
	for range 5 {
		c.List(CacheDir("example.com"), "", 0)
		c.Remove([]CacheTarget{{Dir: CacheDir("example.com")}})
	}
	<-done
	c.Remove([]CacheTarget{{Dir: CacheDir("com")}})
	if c.Len() != 0 || c.Bytes() != 0 {
		t.Fatalf("%d left, %d bytes", c.Len(), c.Bytes())
	}
}

// how long a shard's lock is held for the copy of a full shard of a million-entry cache
func BenchmarkCacheShardCopyMillion(b *testing.B) {
	c := newRespCache(1000000, 3600)
	for i := range 1000000 {
		putName(b, c, fmt.Sprintf("host%d.zone%d.example", i, i%5000), 3600)
	}
	sh := c.shards[0]
	buf := make([]*cacheEntry, 0, len(sh.m))
	b.ResetTimer()
	for range b.N {
		buf = buf[:0]
		sh.mu.RLock()
		for _, e := range sh.m {
			buf = append(buf, e)
		}
		sh.mu.RUnlock()
	}
}

// What is deleted while a Find is in the box is what was shown: only the names that contain it.
func TestCacheRemoveWithFind(t *testing.T) {
	c := newRespCache(1000, 3600)
	for _, n := range []string{"ads.example.com", "www.example.com", "ads.example.net"} {
		putName(t, c, n, 300)
	}
	if n := c.Remove([]CacheTarget{{Dir: CacheDir("com"), Find: "ADS"}}); n != 1 || c.Len() != 2 {
		t.Fatalf("folder with find: %d, %d left", n, c.Len())
	}
	if n := c.Remove([]CacheTarget{{All: true, Find: "ads"}}); n != 1 || c.Len() != 1 {
		t.Fatalf("pool with find: %d, %d left", n, c.Len())
	}
}

// a policy row's answers are kept under a key that ends in "|@tag": they belong under their own name
func TestCacheKeyOfPolicyRow(t *testing.T) {
	for _, tag := range []string{"10.0.0.1", "pool=>other.example", "10.0.0.1,10.0.0.2"} {
		key := "www.example.com|28|1|17|1232|10.1.2.0/24|@" + tag
		if n := keyName(key); n != "www.example.com" {
			t.Fatalf("%s: name %q", tag, n)
		}
		n, qt, flags, size, subnet, ok := splitCacheKey(key)
		if !ok || n != "www.example.com" || qt != 28 || flags != 17 || size != 1232 || subnet != "10.1.2.0/24" {
			t.Fatal(n, qt, flags, size, subnet, ok)
		}
	}
	c := newRespCache(100, 3600)
	q := cacheQuery("www.example.com", 1, withOPT(1232, false))
	resp := mkResp(q, 0, [][]byte{aRR("www.example.com", 300)}, nil, nil)
	c.Put("www.example.com|1|1|1|0|", resp)
	c.Put("www.example.com|1|1|1|0||@10.0.0.1", resp)
	l, err := c.List(CacheDir(""), "", 0)
	if err != nil || l.Total != 2 || len(l.Folders) != 1 || l.Folders[0].Label != "com" || l.Folders[0].Count != 2 {
		t.Fatalf("%+v %v", l, err)
	}
	if n := c.Remove([]CacheTarget{{Dir: CacheDir("example.com")}}); n != 2 {
		t.Fatal("deleted", n)
	}
}
