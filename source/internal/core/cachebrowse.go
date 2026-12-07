package core

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Looking into the answer cache and removing single answers or whole subtrees (Operate ▸ DNS Cache, --cache-show,
// --cache-delete).  The cache is a set of hash maps, so a "folder" (a domain and everything below it) is worked out
// by walking every entry.  The walk holds one shard's read lock at a time, only one walk runs at once, and a walk is
// made only when somebody asks.
//
// Names are the raw bytes of the question and can hold anything, so a folder or an entry is identified by its bytes
// in base64 (Dir, ID) and only the text beside it is made printable.

const (
	CacheListDefault = 200
	CacheListMax     = 5000
	CacheDeleteMax   = 1000 // items in one delete
)

var cacheScan sync.Mutex

type CachePool struct {
	Pool    int    `json:"pool"` // 0 is the shared pool, otherwise the gateway's group number
	Label   string `json:"label"`
	Entries int    `json:"entries"`
	Bytes   int    `json:"bytes"`
}

type CacheFolder struct {
	Dir      string `json:"dir"`
	Label    string `json:"label"`
	Name     string `json:"name"`
	Count    int    `json:"count"`
	Failures int    `json:"failures"`
}

type CacheItem struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	Transport string `json:"transport"`
	UDPSize   int    `json:"udp_size"`
	Flags     string `json:"flags"`
	Subnet    string `json:"subnet"`
	Rcode     string `json:"rcode"`
	Failure   bool   `json:"failure"`
	Expires   int    `json:"expires"` // seconds left
	Life      int    `json:"life"`    // seconds it was kept for
	Bytes     int    `json:"bytes"`
	Added     bool   `json:"added"` // put in by hand: serves any client network, UDP or TCP
}

type CacheRecord struct {
	Section string `json:"section"`
	Name    string `json:"name"`
	TTL     uint32 `json:"ttl"`
	Type    string `json:"type"`
	Data    string `json:"data"`
}

type CacheDetail struct {
	AskedBy   string `json:"asked_by,omitempty"`   // the client that last asked (lastasked.go)
	AskedName string `json:"asked_name,omitempty"` // its name, when one is known
	AskedAgo  int    `json:"asked_ago"`            // seconds since it asked
	CacheItem
	Records []CacheRecord `json:"records"`
}

type CacheListing struct {
	Pool        int           `json:"pool"`
	Dir         string        `json:"dir"`
	Folders     []CacheFolder `json:"folders"`
	Entries     []CacheItem   `json:"entries"`
	MoreFolders int           `json:"more_folders"`
	MoreEntries int           `json:"more_entries"`
	Total       int           `json:"total"` // answers for dir and below that match, shown or not
}

// CacheTarget is one thing to delete: an entry (ID), a folder and everything under it (Dir), or a whole pool (All).
// Pool -1 means every pool.
type CacheTarget struct {
	Pool int    `json:"pool"`
	ID   string `json:"id,omitempty"`
	Dir  string `json:"dir,omitempty"`
	All  bool   `json:"all,omitempty"`
	// Find limits a folder or a pool to the names that contain it, as the Find box of the page does: what is
	// deleted is what was shown.
	Find string `json:"find,omitempty"`
}

func cacheFind(s string) string { return strings.ToLower(strings.Trim(strings.TrimSpace(s), ".")) }

func cacheEnc(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }

func cacheDec(s string) (string, error) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return "", errors.New("bad cache identifier")
	}
	return string(b), nil
}

// CacheDir is the identifier of the folder of a domain name as typed ("" or "." is the top).
func CacheDir(name string) string {
	return cacheEnc(strings.ToLower(strings.Trim(strings.TrimSpace(name), ".")))
}

// printable writes bytes that are not plain text the way zone files do (\DDD).
func printable(s string) string {
	ok := utf8.ValidString(s)
	for i := 0; ok && i < len(s); i++ {
		ok = s[i] >= 0x20 && s[i] != 0x7f
	}
	if ok {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if c := s[i]; c < 0x21 || c > 0x7e {
			fmt.Fprintf(&b, "\\%03d", c)
		} else {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// plainKey is a key without the "|@tag" that keeps the answers of a policy row's servers apart (dnsfront.go).
func plainKey(key string) string {
	if j := strings.LastIndexByte(key, '|'); j >= 0 && j+1 < len(key) && key[j+1] == '@' {
		return key[:j]
	}
	return key
}

// splitCacheKey takes a key (see keyBytes) apart from the right: the name may itself hold a '|'.
func splitCacheKey(key string) (name string, qtype uint16, flags, size int, subnet string, ok bool) {
	var f [5]string
	rest := plainKey(key)
	for i := 4; i >= 0; i-- {
		j := strings.LastIndexByte(rest, '|')
		if j < 0 {
			return "", 0, 0, 0, "", false
		}
		f[i], rest = rest[j+1:], rest[:j]
	}
	qt, e1 := strconv.ParseUint(f[0], 10, 16)
	flags, e2 := strconv.Atoi(f[2])
	size, e3 := strconv.Atoi(f[3])
	return rest, uint16(qt), flags, size, f[4], e1 == nil && e2 == nil && e3 == nil
}

// keyName is the name part of a key, without taking the rest apart.
func keyName(key string) string {
	key = plainKey(key)
	j := len(key)
	for i := 0; i < 5; i++ {
		if j = strings.LastIndexByte(key[:j], '|'); j < 0 {
			return ""
		}
	}
	if n := key[:j]; n != "." {
		return n
	}
	return "" // the root zone's own entries sit at the top
}

// each calls f for every entry that has not expired.  Only the entries' pointers are copied under a shard's lock
// and f runs after it is released, so a query waits for the copy and not for the walk.  (An entry's key, message,
// times and failure mark never change once it is stored.)
func (c *RespCache) each(f func(e *cacheEntry, age time.Duration)) {
	now := c.now()
	var buf []*cacheEntry
	for _, sh := range c.shards {
		buf = buf[:0]
		sh.mu.RLock()
		for _, e := range sh.m {
			buf = append(buf, e)
		}
		sh.mu.RUnlock()
		for _, e := range buf {
			if age := now.Sub(e.at); age >= 0 && age < e.life {
				f(e, age)
			}
		}
	}
}

func cacheItem(e *cacheEntry, age time.Duration) CacheItem {
	name, qtype, flags, size, subnet, _ := splitCacheKey(e.key)
	var fl []string
	for _, b := range []struct {
		bit  int
		name string
	}{{1, "RD"}, {4, "AD"}, {2, "CD"}, {16, "EDNS"}, {8, "DO"}} {
		if flags&b.bit != 0 {
			fl = append(fl, b.name)
		}
	}
	it := CacheItem{ID: cacheEnc(e.key), Name: printable(name), Type: qtypeName(qtype), Transport: "UDP", UDPSize: size,
		Flags: strings.Join(fl, " "), Subnet: subnet, Failure: e.fail, Expires: int((e.life - age) / time.Second),
		Life: int(e.life / time.Second), Bytes: len(e.msg)}
	if flags&32 != 0 {
		it.Transport = "TCP"
	}
	if flags&cacheAdded != 0 {
		it.Added, it.Transport = true, "added"
	}
	if len(e.msg) >= 4 {
		it.Rcode = strings.ToUpper(rcodeName(int(e.msg[3] & 0x0F)))
	}
	return it
}

// List is one level of the tree: the folders directly under dir and the answers for dir itself.  find keeps only
// names that contain it.
func (c *RespCache) List(dir, find string, limit int) (CacheListing, error) {
	d, err := cacheDec(dir)
	if err != nil {
		return CacheListing{}, err
	}
	if limit <= 0 {
		limit = CacheListDefault
	}
	limit = min(limit, CacheListMax)
	find = cacheFind(find)
	type count struct{ n, fail int }
	folders := map[string]*count{}
	var here []CacheItem
	suffix := "." + d
	cacheScan.Lock()
	defer cacheScan.Unlock()
	c.each(func(e *cacheEntry, age time.Duration) {
		name := keyName(e.key)
		if find != "" && !strings.Contains(name, find) {
			return
		}
		if name == d {
			here = append(here, cacheItem(e, age))
			return
		}
		below := name
		if d != "" {
			if !strings.HasSuffix(name, suffix) {
				return
			}
			below = name[:len(name)-len(suffix)]
		}
		label := below[strings.LastIndexByte(below, '.')+1:]
		f := folders[label]
		if f == nil {
			f = &count{}
			folders[label] = f
		}
		f.n++
		if e.fail {
			f.fail++
		}
	})
	out := CacheListing{Dir: dir, Folders: []CacheFolder{}, Entries: []CacheItem{}, Total: len(here)}
	for _, f := range folders {
		out.Total += f.n
	}
	labels := make([]string, 0, len(folders))
	for l := range folders {
		labels = append(labels, l)
	}
	sort.Strings(labels)
	if len(labels) > limit {
		out.MoreFolders, labels = len(labels)-limit, labels[:limit]
	}
	for _, l := range labels {
		full := l
		if d != "" {
			full = l + suffix
		}
		out.Folders = append(out.Folders, CacheFolder{Dir: cacheEnc(full), Label: printable(l), Name: printable(full), Count: folders[l].n, Failures: folders[l].fail})
	}
	sort.Slice(here, func(i, j int) bool {
		if here[i].Type != here[j].Type {
			return here[i].Type < here[j].Type
		}
		return here[i].ID < here[j].ID
	})
	if len(here) > limit {
		out.MoreEntries, here = len(here)-limit, here[:limit]
	}
	out.Entries = append(out.Entries, here...)
	return out, nil
}

// Detail is one answer with its records.  ok is false when it is not (or no longer) in the cache.  Reading it here
// counts as no hit and does not move it in the LRU order.
func (c *RespCache) Detail(id string) (CacheDetail, bool) {
	key, err := cacheDec(id)
	if err != nil {
		return CacheDetail{}, false
	}
	sh := c.shardFor(key)
	sh.mu.RLock()
	e := sh.m[key]
	sh.mu.RUnlock()
	if e == nil {
		return CacheDetail{}, false
	}
	age := c.now().Sub(e.at)
	if age < 0 || age >= e.life {
		return CacheDetail{}, false
	}
	d := CacheDetail{CacheItem: cacheItem(e, age), Records: cacheRecords(e.msg, uint32(age/time.Second))}
	if a := e.asker.Load(); a != nil {
		d.AskedBy = a.addr.Unmap().String()
		d.AskedAgo = max(0, int((c.now().UnixNano()-a.at.Load())/int64(time.Second)))
	}
	return d, true
}

// cacheRecords lists the records of a stored answer, with the TTLs a client would see now.
func cacheRecords(msg []byte, age uint32) []CacheRecord {
	out := []CacheRecord{}
	rrs, _, ok := recordsAfterQuestion(msg)
	if !ok {
		return out
	}
	an, ns := int(binary.BigEndian.Uint16(msg[6:])), int(binary.BigEndian.Uint16(msg[8:]))
	for i, rr := range rrs {
		if rr.typ == typeOPT {
			continue
		}
		section := "additional"
		if i < an {
			section = "answer"
		} else if i < an+ns {
			section = "authority"
		}
		name, _, err := ReadName(msg, rr.start)
		if err != nil {
			continue
		}
		ttl := binary.BigEndian.Uint32(msg[rr.rdataOff-6:])
		if ttl > age {
			ttl -= age
		} else {
			ttl = 0
		}
		out = append(out, CacheRecord{Section: section, Name: printable(name), TTL: ttl, Type: qtypeName(rr.typ), Data: recordData(msg, rr)})
	}
	return out
}

// recordData writes the data of a record as a zone file would; types it does not know are written in the generic
// form of RFC 3597.
func recordData(msg []byte, rr dnsRR) string {
	b := msg[rr.rdataOff:rr.end]
	nameAt := func(off int) (string, int, bool) {
		if off >= rr.end {
			return "", 0, false
		}
		n, next, err := ReadName(msg, off)
		if err != nil || next > rr.end {
			return "", 0, false
		}
		if n != "." {
			n += "."
		}
		return printable(n), next, true
	}
	u16 := func(i int) uint16 { return binary.BigEndian.Uint16(b[i:]) }
	switch rr.typ {
	case 1, 28: // A, AAAA
		if a, ok := netip.AddrFromSlice(b); ok {
			return a.String()
		}
	case 2, 5, 12, 39: // NS, CNAME, PTR, DNAME
		if n, _, ok := nameAt(rr.rdataOff); ok {
			return n
		}
	case 15: // MX
		if len(b) > 2 {
			if n, _, ok := nameAt(rr.rdataOff + 2); ok {
				return fmt.Sprintf("%d %s", u16(0), n)
			}
		}
	case 33: // SRV
		if len(b) > 6 {
			if n, _, ok := nameAt(rr.rdataOff + 6); ok {
				return fmt.Sprintf("%d %d %d %s", u16(0), u16(2), u16(4), n)
			}
		}
	case 6: // SOA
		if m, next, ok := nameAt(rr.rdataOff); ok {
			if r, next, ok := nameAt(next); ok && next+20 <= rr.end {
				v := func(i int) uint32 { return binary.BigEndian.Uint32(msg[next+4*i:]) }
				return fmt.Sprintf("%s %s %d %d %d %d %d", m, r, v(0), v(1), v(2), v(3), v(4))
			}
		}
	case 16, 99: // TXT, SPF
		var parts []string
		for i := 0; i < len(b); {
			n := int(b[i])
			if i+1+n > len(b) {
				break
			}
			parts = append(parts, `"`+printable(string(b[i+1:i+1+n]))+`"`)
			i += 1 + n
		}
		return strings.Join(parts, " ")
	case 257: // CAA
		if len(b) > 2 && 2+int(b[1]) <= len(b) {
			return fmt.Sprintf(`%d %s "%s"`, b[0], printable(string(b[2:2+int(b[1])])), printable(string(b[2+int(b[1]):])))
		}
	}
	return fmt.Sprintf("\\# %d %s", len(b), hex.EncodeToString(b))
}

// Remove drops what the targets name and says how many answers went.  The targets must have been checked
// (CheckCacheTargets) and already be those of this pool.
func (c *RespCache) Remove(targets []CacheTarget) int {
	keys, dirs := []string{}, map[string][]string{} // folder ("" is the top) -> what a name under it must contain
	for _, t := range targets {
		switch {
		case t.All && cacheFind(t.Find) == "":
			return c.clear()
		case t.All:
			dirs[""] = append(dirs[""], cacheFind(t.Find))
		case t.ID != "":
			if k, err := cacheDec(t.ID); err == nil {
				keys = append(keys, k)
			}
		default:
			if d, err := cacheDec(t.Dir); err == nil && d != "" {
				dirs[d] = append(dirs[d], cacheFind(t.Find))
			}
		}
	}
	n := 0
	if len(dirs) > 0 {
		under := func(name string) bool {
			for at := name; ; {
				for _, find := range dirs[at] {
					if strings.Contains(name, find) {
						return true
					}
				}
				if at == "" {
					return false
				}
				i := strings.IndexByte(at, '.')
				if i < 0 {
					at = ""
				} else {
					at = at[i+1:]
				}
			}
		}
		cacheScan.Lock()
		// find them without the write lock, then take it only to drop what was found
		var found []*cacheEntry
		c.each(func(e *cacheEntry, _ time.Duration) {
			if under(keyName(e.key)) {
				found = append(found, e)
			}
		})
		for len(found) > 0 { // one shard at a time and in small batches, so queries get in during a large delete
			sh, k := found[0].sh, 1
			for k < len(found) && k < 512 && found[k].sh == sh {
				k++
			}
			sh.mu.Lock()
			for _, e := range found[:k] {
				if sh.m[e.key] == e { // not replaced in between
					sh.drop(e)
					n++
				}
			}
			sh.mu.Unlock()
			found = found[k:]
		}
		cacheScan.Unlock()
	}
	for _, k := range keys {
		sh := c.shardFor(k)
		sh.mu.Lock()
		if e := sh.m[k]; e != nil {
			sh.drop(e)
			n++
		}
		sh.mu.Unlock()
	}
	return n
}

// CheckCacheTargets refuses a delete that does not say exactly what it means: an empty or damaged target must
// never end up emptying a cache.
func CheckCacheTargets(targets []CacheTarget) error {
	if len(targets) == 0 {
		return errors.New("nothing to delete was named")
	}
	if len(targets) > CacheDeleteMax {
		return fmt.Errorf("at most %d items at a time", CacheDeleteMax)
	}
	for _, t := range targets {
		n := 0
		for _, set := range []bool{t.All, t.ID != "", t.Dir != ""} {
			if set {
				n++
			}
		}
		if n != 1 || t.Pool < -1 {
			return errors.New("each item must name one entry, one folder or a whole pool")
		}
		if s := t.ID + t.Dir; s != "" {
			if d, err := cacheDec(s); err != nil || d == "" {
				return errors.New("bad cache identifier")
			}
		}
	}
	return nil
}

func (s *Supervisor) cacheOf(pool int) (*RespCache, error) {
	for _, pi := range s.PoolList() {
		if pi.Key == pool && pi.Pool != nil && pi.Pool.Cache != nil {
			return pi.Pool.Cache, nil
		}
	}
	return nil, errors.New("this node keeps no answer cache for that pool")
}

// CachePools lists the pools of this node that keep an answer cache.
func (s *Supervisor) CachePools() []CachePool {
	out := []CachePool{}
	for _, pi := range s.PoolList() {
		if pi.Pool == nil || pi.Pool.Cache == nil {
			continue
		}
		label := "Shared Pool"
		if pi.Key != 0 {
			label = "Gateway " + strconv.Itoa(pi.Key)
		}
		out = append(out, CachePool{Pool: pi.Key, Label: label, Entries: pi.Pool.Cache.Len(), Bytes: pi.Pool.Cache.Bytes()})
	}
	return out
}

func (s *Supervisor) CacheList(pool int, dir, find string, limit int) (CacheListing, error) {
	c, err := s.cacheOf(pool)
	if err != nil {
		return CacheListing{}, err
	}
	l, err := c.List(dir, find, limit)
	l.Pool = pool
	return l, err
}

func (s *Supervisor) CacheEntry(pool int, id string) (CacheDetail, error) {
	c, err := s.cacheOf(pool)
	if err != nil {
		return CacheDetail{}, err
	}
	d, ok := c.Detail(id)
	if !ok {
		return CacheDetail{}, errors.New("that answer is no longer in the cache")
	}
	if d.AskedBy != "" {
		d.AskedName = Qstats.NameFor(d.AskedBy, time.Second)
	}
	return d, nil
}

// CacheRemove applies the targets to this node's pools and says how many answers went.
func (s *Supervisor) CacheRemove(targets []CacheTarget) int {
	n := 0
	for _, pi := range s.PoolList() {
		if pi.Pool == nil || pi.Pool.Cache == nil {
			continue
		}
		var mine []CacheTarget
		for _, t := range targets {
			if t.Pool == -1 || t.Pool == pi.Key {
				mine = append(mine, t)
			}
		}
		if len(mine) > 0 {
			n += pi.Pool.Cache.Remove(mine)
		}
	}
	return n
}
