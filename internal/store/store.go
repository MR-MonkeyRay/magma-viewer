// Package store indexes the image directory in memory and generates cached
// thumbnails.
package store

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/webp"

	"magma-viewer/internal/fsutil"
)

// TimeLayout is the timestamp prefix of stored file names.
const TimeLayout = "20060102-150405"

var (
	ErrNotFound = errors.New("image not found")

	// errUndecodable marks a source image the thumbnailer cannot read.
	errUndecodable = errors.New("cannot decode image")

	namePattern = regexp.MustCompile(`^(\d{8}-\d{6})_([0-9a-f]{32})\.[a-z]+$`)

	allowedExt = map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".webp": true, ".gif": true}

	// Decoding a 4K image needs ~35 MB. This is shared across all stores so
	// several boards cannot multiply decode memory.
	thumbSem = make(chan struct{}, min(2, runtime.NumCPU()))
)

type Item struct {
	Name string    `json:"name"`
	Size int64     `json:"size"`
	Time time.Time `json:"time"`
	W    int       `json:"w,omitempty"` // pixel size, 0 when the header is unreadable
	H    int       `json:"h,omitempty"`
	MD5  string    `json:"-"` // only known when encoded in the file name
	mod  time.Time // tie-breaker for items saved within the same second
}

type Store struct {
	dir      string
	thumbDir string
	tmpDir   string         // same file system as dir, but renames there do not touch dir's mtime
	loc      *time.Location // zone of the timestamps in file names

	scanMu sync.Mutex // serialises Rescan and Import so neither drops the other's result

	mu     sync.RWMutex
	items  []Item // newest first
	byName map[string]int
	dirMod time.Time
	gen    uint64    // bumped on every index change
	synced time.Time // when the last full rescan finished

	thumbLocks sync.Map // name -> *sync.Mutex, held while rendering
	undecoded  sync.Map // name -> fileStamp of a source that failed to decode, so it is not retried on every request
}

func New(dir string) (*Store, error) {
	s := &Store{
		dir:      dir,
		thumbDir: filepath.Join(dir, ".thumbs"),
		tmpDir:   filepath.Join(dir, ".state", "tmp"),
	}
	for _, d := range []string{s.thumbDir, s.tmpDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, err
		}
	}
	loc, err := archiveLocation(filepath.Join(dir, ".state", "archive.json"))
	if err != nil {
		return nil, err
	}
	s.loc = loc
	if err := s.Rescan(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) Dir() string { return s.dir }

// archiveLocation returns the zone file names were written in. The first run
// records the local zone, so moving the archive to a host or container with
// another TZ does not shift every stored time.
func archiveLocation(path string) (*time.Location, error) {
	var rec struct {
		TZ string `json:"tz"`
	}
	data, err := os.ReadFile(path)
	switch {
	case err == nil:
		// "Local" would follow whatever host the archive lands on, defeating the record.
		if json.Unmarshal(data, &rec) != nil || rec.TZ == "" || rec.TZ == "Local" {
			return nil, fmt.Errorf("%s is damaged: restore it, or delete it to record the current time zone", path)
		}
		loc, err := time.LoadLocation(rec.TZ)
		if err != nil {
			return nil, fmt.Errorf("archive time zone %q (%s): %w", rec.TZ, path, err)
		}
		if cur := localZoneName(); cur != rec.TZ {
			log.Printf("store: WARNING file names use time zone %s, the local zone is %q; keeping %s", rec.TZ, cur, rec.TZ)
		}
		return loc, nil
	case !errors.Is(err, os.ErrNotExist):
		return nil, err
	}
	rec.TZ = localZoneName()
	if rec.TZ == "" {
		log.Printf("store: WARNING cannot tell which time zone file names use; set TZ (e.g. Asia/Shanghai) so stored times survive a move")
		return time.Local, nil
	}
	loc, err := time.LoadLocation(rec.TZ)
	if err != nil {
		return nil, err
	}
	// Failing to record is not fatal: this run uses the zone anyway and the next start tries again.
	data, _ = json.Marshal(rec)
	if err := fsutil.WriteFile(path, data, 0o644); err != nil {
		log.Printf("store: save %s: %v", path, err)
	}
	return loc, nil
}

// localZoneName names the zone time.Local was loaded from, or "" when unknown.
func localZoneName() string {
	tz, set := os.LookupEnv("TZ")
	localtime, _ := os.Readlink("/etc/localtime")
	return zoneName(tz, set, localtime)
}

// zoneName mirrors how Go picks the local zone: TZ when set (empty means
// UTC), otherwise /etc/localtime, which usually links into a zoneinfo tree.
func zoneName(tz string, set bool, localtime string) string {
	if set {
		tz = strings.TrimPrefix(tz, ":")
		if tz == "" {
			return "UTC"
		}
		if _, err := time.LoadLocation(tz); err != nil || tz == "Local" {
			return "" // Go falls back to UTC here, but the name the user meant is unknown
		}
		return tz
	}
	if _, name, ok := strings.Cut(localtime, "zoneinfo/"); ok {
		if _, err := time.LoadLocation(name); err == nil {
			return name
		}
	}
	return ""
}

// FileName builds the canonical stored name for an image saved at t.
func (s *Store) FileName(t time.Time, sum, ext string) string {
	return t.In(s.loc).Format(TimeLayout) + "_" + sum + ext
}

// IsAllowedExt reports whether ext (with dot) is a supported image extension.
func IsAllowedExt(ext string) bool { return allowedExt[strings.ToLower(ext)] }

// IsImageName matches the visible image files indexed by the gallery.
func IsImageName(name string) bool {
	return !strings.HasPrefix(name, ".") && IsAllowedExt(filepath.Ext(name))
}

// imageSize reads only the image header, so it is cheap even for large files.
func imageSize(path string) (int, int) {
	f, err := os.Open(path)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

func parseItem(name string, info os.FileInfo, loc *time.Location) Item {
	it := Item{Name: name, Size: info.Size(), Time: info.ModTime(), mod: info.ModTime()}
	if m := namePattern.FindStringSubmatch(name); m != nil {
		if t, err := time.ParseInLocation(TimeLayout, m[1], loc); err == nil {
			it.Time = t
		}
		it.MD5 = m[2]
	}
	return it
}

// newerFirst orders items newest first.
func newerFirst(a, b Item) int {
	if c := b.Time.Compare(a.Time); c != 0 {
		return c
	}
	if c := b.mod.Compare(a.mod); c != 0 {
		return c
	}
	return strings.Compare(b.Name, a.Name)
}

// reindex installs items, which must already be sorted; the caller holds mu.
func (s *Store) reindex(items []Item) {
	byName := make(map[string]int, len(items))
	for i, it := range items {
		byName[it.Name] = i
	}
	s.items, s.byName = items, byName
	s.gen++
}

// Rescan rebuilds the index from the directory contents.
func (s *Store) Rescan() error {
	return s.rescan(context.Background(), false)
}

// RescanForArchive must not silently omit an original that will be deleted.
func (s *Store) RescanForArchive(ctx context.Context) error {
	return s.rescan(ctx, true)
}

func (s *Store) rescan(ctx context.Context, strict bool) error {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	dirInfo, err := os.Stat(s.dir)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	// Reuse known dimensions so a rescan does not reopen every file.
	s.mu.RLock()
	prev := make(map[string]Item, len(s.items))
	for _, it := range s.items {
		prev[it.Name] = it
	}
	s.mu.RUnlock()

	items := make([]Item, 0, len(entries))
	for _, e := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		name := e.Name()
		if e.IsDir() || !IsImageName(name) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			if strict && !errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("无法读取原图 %s 的文件信息：%w", name, err)
			}
			continue
		}
		it := parseItem(name, info, s.loc)
		if p, ok := prev[name]; ok && p.Size == it.Size && p.mod.Equal(it.mod) {
			it.W, it.H = p.W, p.H
		} else {
			it.W, it.H = imageSize(filepath.Join(s.dir, name))
		}
		items = append(items, it)
	}
	slices.SortFunc(items, newerFirst)
	s.mu.Lock()
	s.reindex(items)
	s.dirMod = dirInfo.ModTime()
	s.synced = time.Now()
	s.mu.Unlock()
	return nil
}

// Import durably saves r as name in the directory and indexes it.
func (s *Store) Import(r io.Reader, name string) error {
	tmp, err := fsutil.WriteTemp(s.tmpDir, ".import", r, 0o644)
	if err != nil {
		return err
	}
	defer os.Remove(tmp) // no-op once renamed
	dst := filepath.Join(s.dir, name)

	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	before, err := os.Stat(s.dir)
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		return err
	}
	_ = fsutil.SyncDir(s.dir) // best effort: the file is in place and must be indexed either way
	after, aerr := os.Stat(s.dir)
	info, err := os.Stat(dst)
	if err != nil {
		return err
	}
	it := parseItem(name, info, s.loc)
	it.W, it.H = imageSize(dst)

	s.mu.Lock()
	defer s.mu.Unlock()
	// Our own rename should not trigger a full rescan, unless something else
	// had already changed the directory since the last one. A change by
	// another process between the two Stat calls would be missed here; the
	// periodic resync in Watch catches it.
	if aerr == nil && before.ModTime().Equal(s.dirMod) {
		s.dirMod = after.ModTime()
	}
	items := slices.Clone(s.items)
	if i, ok := s.byName[name]; ok {
		items = slices.Delete(items, i, i+1)
	}
	i, _ := slices.BinarySearchFunc(items, it, newerFirst)
	s.reindex(slices.Insert(items, i, it))
	return nil
}

// resyncEvery bounds how long a missed directory change can stay unindexed.
const resyncEvery = 30 * time.Minute

// Watch rescans when the directory mtime changes, picking up manual edits,
// and at least every resyncEvery regardless.
func (s *Store) Watch(stop <-chan struct{}, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			info, err := os.Stat(s.dir)
			if err != nil {
				continue
			}
			s.mu.RLock()
			changed := !info.ModTime().Equal(s.dirMod) || time.Since(s.synced) >= resyncEvery
			s.mu.RUnlock()
			if changed {
				if err := s.Rescan(); err != nil {
					log.Printf("store: rescan: %v", err)
				}
			}
		}
	}
}

// Generation changes whenever the index does, for callers caching derived data.
func (s *Store) Generation() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.gen
}

// A Locator picks an item by its newest-first position while the index is
// locked; see ListAt.
type Locator func(items []Item, byName map[string]int) (int, bool)

// ByName locates the item called name.
func ByName(name string) Locator {
	return func(_ []Item, byName map[string]int) (int, bool) {
		i, ok := byName[name]
		return i, ok
	}
}

// ByDay locates the oldest item at or after the day's start (asc), or the
// newest item strictly before the next day's start (desc). The caller supplies
// the corresponding boundary. A day without pictures lands on its nearest
// neighbour in reading direction.
func ByDay(boundary time.Time, asc bool) Locator {
	return func(items []Item, _ map[string]int) (int, bool) {
		if len(items) == 0 {
			return 0, false
		}
		i := sort.Search(len(items), func(i int) bool { return items[i].Time.Before(boundary) })
		if asc {
			return max(i-1, 0), true
		}
		return min(i, len(items)-1), true
	}
}

// ListAt is List, except that when loc finds an item the page holding it is
// returned instead, along with its name. Locating and paging share one lock,
// so a picture arriving in between cannot shift the result.
func (s *Store) ListAt(page, size int, asc bool, loc Locator) (items []Item, total, gotPage int, focus string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	total = len(s.items)
	if loc != nil {
		if i, ok := loc(s.items, s.byName); ok {
			pos := i
			if asc {
				pos = total - 1 - i
			}
			page, focus = pos/size+1, s.items[i].Name
		}
	}
	page = min(max(page, 1), max((total+size-1)/size, 1))
	start, end := (page-1)*size, min(page*size, total)
	items = make([]Item, 0, max(end-start, 0))
	for i := start; i < end; i++ {
		idx := i
		if asc {
			idx = total - 1 - i
		}
		items = append(items, s.items[idx])
	}
	return items, total, page, focus
}

// Range selects pictures by time and position; see ListRange.
type Range struct {
	From, To time.Time // From is inclusive, To exclusive; zero leaves that end open
	After    string    // continue past this picture in reading order
	Asc      bool      // oldest first
	Limit    int
}

// ListRange returns up to Limit items of a time span in reading order, how
// many items the span holds in all and whether more follow. Continuing after
// a name rather than at a page number keeps the sequence free of repeats and
// gaps when a new picture arrives in between. ok is false when After names no
// picture.
func (s *Store) ListRange(q Range) (items []Item, total int, more, ok bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	before := func(t time.Time) int { // first position saved before t
		return sort.Search(len(s.items), func(i int) bool { return s.items[i].Time.Before(t) })
	}
	start, end := 0, len(s.items)
	if !q.To.IsZero() {
		start = before(q.To)
	}
	if !q.From.IsZero() {
		end = max(before(q.From), start)
	}
	total = end - start
	if q.After != "" {
		i, found := s.byName[q.After]
		if !found {
			return nil, 0, false, false
		}
		// The named picture may lie outside the span, which still bounds the result.
		if q.Asc {
			end = max(min(end, i), start)
		} else {
			start = min(max(start, i+1), end)
		}
	}
	n := min(end-start, q.Limit)
	items = make([]Item, 0, n)
	for i := range n {
		idx := start + i
		if q.Asc {
			idx = end - 1 - i
		}
		items = append(items, s.items[idx])
	}
	return items, total, end-start > n, true
}

// Writable checks that new files can be saved: a temp file can be written
// and renamed into the image directory. The latter is only asked of the OS,
// since a real probe file would change the directory and trigger a rescan.
func (s *Store) Writable() error {
	tmp, err := fsutil.WriteTemp(s.tmpDir, ".probe", strings.NewReader("ok"), 0o644)
	if err != nil {
		return err
	}
	os.Remove(tmp)
	return dirWritable(s.dir)
}

// Bytes is the total size of the archive.
func (s *Store) Bytes() int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var n int64
	for _, it := range s.items {
		n += it.Size
	}
	return n
}

func (s *Store) Count() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.items)
}

// All returns a snapshot of every item, newest first.
func (s *Store) All() []Item {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return append([]Item(nil), s.items...)
}

func (s *Store) Get(name string) (Item, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	i, ok := s.byName[name]
	if !ok {
		return Item{}, false
	}
	return s.items[i], true
}

func (s *Store) Latest() (Item, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.items) == 0 {
		return Item{}, false
	}
	return s.items[0], true
}

// Path returns the on-disk path for an indexed name, which also rules out
// path traversal.
func (s *Store) Path(name string) (string, error) {
	if _, ok := s.Get(name); !ok {
		return "", ErrNotFound
	}
	return filepath.Join(s.dir, name), nil
}

// FileMD5 returns the md5 of an item, computing it when the name lacks one.
func (s *Store) FileMD5(it Item) (string, error) {
	if it.MD5 != "" {
		return it.MD5, nil
	}
	f, err := os.Open(filepath.Join(s.dir, it.Name))
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := md5.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Size selects a cached rendition of an image.
type Size int

const (
	Small   Size = iota // grid thumbnail
	Preview             // lightbox / hero, much lighter than a 4K original
)

var sizeEdge = map[Size]int{Small: 480, Preview: 1600}

func previewIsOriginal(it Item) bool {
	return strings.EqualFold(filepath.Ext(it.Name), ".gif") ||
		(it.W > 0 && it.H > 0 && max(it.W, it.H) <= sizeEdge[Preview])
}

func (s *Store) cachePath(name string, size Size) string {
	if size == Preview {
		return filepath.Join(s.thumbDir, name+".m.jpg")
	}
	return filepath.Join(s.thumbDir, name+".jpg")
}

// Thumb returns a cached JPEG, generating it if needed. For Preview, GIFs and
// images within 1600px are served as-is.
func (s *Store) Thumb(name string, size Size) (string, error) {
	it, ok := s.Get(name)
	if !ok {
		return "", ErrNotFound
	}
	src := filepath.Join(s.dir, name)
	if size == Preview && previewIsOriginal(it) {
		return src, nil
	}
	dst := s.cachePath(name, size)
	if fresh(dst, src) {
		return dst, nil
	}
	if err := s.Ensure(name); err != nil {
		return "", err
	}
	return dst, nil
}

// Ensure generates all missing renditions of name with a single decode.
func (s *Store) Ensure(name string) error {
	src := filepath.Join(s.dir, name)
	small, preview := s.cachePath(name, Small), s.cachePath(name, Preview)
	if it, ok := s.Get(name); ok && previewIsOriginal(it) {
		_ = os.Remove(preview) // best effort: remove renditions no longer used
		preview = ""
	}
	if fresh(small, src) && (preview == "" || fresh(preview, src)) {
		return nil
	}
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	stamp := fileStamp{info.Size(), info.ModTime()}
	if s.knownUndecodable(name, stamp) {
		return fmt.Errorf("thumbnail %s: %w", name, errUndecodable)
	}

	mu := &sync.Mutex{}
	if l, loaded := s.thumbLocks.LoadOrStore(name, mu); loaded {
		mu = l.(*sync.Mutex)
	}
	mu.Lock()
	defer func() {
		mu.Unlock()
		// Forget the lock so the map does not keep one per image ever shown;
		// a request racing past this only repeats an idempotent render.
		s.thumbLocks.CompareAndDelete(name, mu)
	}()
	if fresh(small, src) && (preview == "" || fresh(preview, src)) {
		return nil
	}
	if s.knownUndecodable(name, stamp) { // decided by whoever held the lock before us
		return fmt.Errorf("thumbnail %s: %w", name, errUndecodable)
	}

	thumbSem <- struct{}{}
	defer func() { <-thumbSem }()
	if err := makeThumbs(src, preview, small); err != nil {
		if errors.Is(err, errUndecodable) {
			s.undecoded.Store(name, stamp)
		}
		return fmt.Errorf("thumbnail %s: %w", name, err)
	}
	s.undecoded.Delete(name)
	return nil
}

// fileStamp identifies one version of a file well enough to cache a verdict on it.
type fileStamp struct {
	size int64
	mod  time.Time
}

func (s *Store) knownUndecodable(name string, stamp fileStamp) bool {
	v, ok := s.undecoded.Load(name)
	return ok && v.(fileStamp).size == stamp.size && v.(fileStamp).mod.Equal(stamp.mod)
}

// Cleanup removes leftovers of interrupted writes (older than an hour, so
// nothing in progress is touched) and cached renditions whose image is gone.
func (s *Store) Cleanup(tempDir string) {
	cutoff := time.Now().Add(-time.Hour)
	n := 0
	sweep := func(dir string, match func(name string) bool) {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() || !match(e.Name()) {
				continue
			}
			if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) && os.Remove(filepath.Join(dir, e.Name())) == nil {
				n++
			}
		}
	}
	isPart := func(name string) bool { return strings.HasSuffix(name, ".part") }
	sweep(s.dir, isPart) // versions before .state/tmp wrote <name>.part next to the images
	sweep(filepath.Join(s.dir, ".state"), isPart)
	sweep(s.tmpDir, func(string) bool { return true })
	sweep(s.thumbDir, func(name string) bool { return strings.HasPrefix(name, ".thumb-") })
	sweep(tempDir, func(name string) bool {
		return strings.HasPrefix(name, "magma-") && strings.HasSuffix(name, ".download")
	})

	// <image>.jpg is the thumbnail, <image>.m.jpg the preview. The source
	// file itself decides, not the index, which may lag a manual copy.
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(s.dir, name))
		return err == nil
	}
	sweep(s.thumbDir, func(name string) bool {
		return !strings.HasPrefix(name, ".") && !exists(strings.TrimSuffix(name, ".m.jpg")) && !exists(strings.TrimSuffix(name, ".jpg"))
	})
	if n > 0 {
		log.Printf("store: removed %d stale temporary or orphaned cache files", n)
	}
}

// Warm generates missing renditions one at a time at startup.
func (s *Store) Warm(stop <-chan struct{}) {
	n := 0
	for _, it := range s.All() {
		select {
		case <-stop:
			return
		default:
		}
		src := filepath.Join(s.dir, it.Name)
		preview := s.cachePath(it.Name, Preview)
		original := previewIsOriginal(it)
		if original {
			_ = os.Remove(preview) // also clean up when the small thumbnail is fresh
		}
		if fresh(s.cachePath(it.Name, Small), src) && (original || fresh(preview, src)) {
			continue
		}
		if err := s.Ensure(it.Name); err != nil {
			log.Printf("store: %v", err)
			continue
		}
		n++
	}
	if n > 0 {
		log.Printf("store: generated thumbnails for %d images", n)
	}
}

func fresh(dst, src string) bool {
	d, err := os.Stat(dst)
	if err != nil {
		return false
	}
	sInfo, err := os.Stat(src)
	return err == nil && !d.ModTime().Before(sInfo.ModTime())
}

func fit(w, h, edge int) (int, int) {
	if w <= edge && h <= edge {
		return w, h
	}
	if w >= h {
		return edge, max(1, h*edge/w)
	}
	return max(1, w*edge/h), edge
}

// scale downsamples to fit within edge by area averaging, flattening
// transparency onto white. Unlike x/image/draw kernels, it keeps one row of
// accumulators instead of allocating 32 bytes per destination/source pixel.
func scale(img image.Image, edge int) *image.RGBA {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	dw, dh := fit(sw, sh, edge)
	out := image.NewRGBA(image.Rect(0, 0, dw, dh))
	pixel := pixelReader(img)

	// xs[dx]..xs[dx+1] is the source column range of destination column dx.
	xs := make([]int, dw+1)
	for dx := range xs {
		xs[dx] = dx * sw / dw
	}
	acc := make([][4]uint32, dw) // r, g, b, count
	for dy := 0; dy < dh; dy++ {
		clear(acc)
		for sy := dy * sh / dh; sy < (dy+1)*sh/dh; sy++ {
			dx := 0
			for sx := 0; sx < sw; sx++ {
				for sx >= xs[dx+1] {
					dx++
				}
				r, g, bl := pixel(b.Min.X+sx, b.Min.Y+sy)
				a := &acc[dx]
				a[0] += uint32(r)
				a[1] += uint32(g)
				a[2] += uint32(bl)
				a[3]++
			}
		}
		row := out.Pix[dy*out.Stride:]
		for dx, a := range acc {
			n := max(a[3], 1)
			row[dx*4+0] = uint8(a[0] / n)
			row[dx*4+1] = uint8(a[1] / n)
			row[dx*4+2] = uint8(a[2] / n)
			row[dx*4+3] = 0xff
		}
	}
	return out
}

// pixelReader returns an 8-bit RGB accessor composited onto white, with fast
// paths for JPEG and PNG decoder types.
func pixelReader(img image.Image) func(x, y int) (uint8, uint8, uint8) {
	switch m := img.(type) {
	case *image.YCbCr:
		return func(x, y int) (uint8, uint8, uint8) {
			ci := m.COffset(x, y)
			return color.YCbCrToRGB(m.Y[m.YOffset(x, y)], m.Cb[ci], m.Cr[ci])
		}
	case *image.RGBA: // premultiplied
		return func(x, y int) (uint8, uint8, uint8) {
			p := m.Pix[m.PixOffset(x, y):]
			w := 0xff - p[3]
			return p[0] + w, p[1] + w, p[2] + w
		}
	case *image.NRGBA: // PNG with alpha
		return func(x, y int) (uint8, uint8, uint8) {
			p := m.Pix[m.PixOffset(x, y):]
			a, w := uint32(p[3]), uint32(0xff-p[3])*0xff
			return uint8((uint32(p[0])*a + w) / 0xff), uint8((uint32(p[1])*a + w) / 0xff), uint8((uint32(p[2])*a + w) / 0xff)
		}
	case *image.Paletted: // GIF and palette PNG: composite each palette entry once
		pal := make([][3]uint8, len(m.Palette))
		for i, c := range m.Palette {
			r, g, b, a := c.RGBA()
			w := 0xffff - a
			pal[i] = [3]uint8{uint8((r + w) >> 8), uint8((g + w) >> 8), uint8((b + w) >> 8)}
		}
		return func(x, y int) (uint8, uint8, uint8) {
			i := int(m.Pix[m.PixOffset(x, y)])
			if i >= len(pal) {
				return 0, 0, 0 // out-of-range index, as image.Paletted.At reports it
			}
			c := pal[i]
			return c[0], c[1], c[2]
		}
	case *image.Gray:
		return func(x, y int) (uint8, uint8, uint8) {
			v := m.Pix[m.PixOffset(x, y)]
			return v, v, v
		}
	default:
		return func(x, y int) (uint8, uint8, uint8) {
			r, g, b, a := m.At(x, y).RGBA()
			w := 0xffff - a
			return uint8((r + w) >> 8), uint8((g + w) >> 8), uint8((b + w) >> 8)
		}
	}
}

// maxDecodePixels bounds memory used by a single source image decode.
const maxDecodePixels = 64 << 20

func makeThumbs(src, previewDst, smallDst string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		f.Close()
		return fmt.Errorf("%w: %v", errUndecodable, err)
	}
	w, h := int64(cfg.Width), int64(cfg.Height)
	// Bound each side first so the product cannot overflow int64.
	if w <= 0 || h <= 0 || w > maxDecodePixels || h > maxDecodePixels || w*h > maxDecodePixels {
		f.Close()
		return fmt.Errorf("%w: image dimensions %dx%d exceed pixel limit %d", errUndecodable, w, h, maxDecodePixels)
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		f.Close()
		return err
	}
	img, _, err := image.Decode(f)
	f.Close()
	if err != nil {
		return fmt.Errorf("%w: %v", errUndecodable, err)
	}
	if previewDst != "" {
		preview := scale(img, sizeEdge[Preview])
		if err := writeJPEG(previewDst, preview, 85); err != nil {
			return err
		}
		// Downscaling from the preview is much cheaper than from the original.
		img = preview
	}
	return writeJPEG(smallDst, scale(img, sizeEdge[Small]), 80)
}

func writeJPEG(dst string, img image.Image, quality int) error {
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".thumb-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := jpeg.Encode(tmp, img, &jpeg.Options{Quality: quality}); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil { // CreateTemp uses 0600
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dst)
}

// DayCount is the number of items saved on one calendar day.
type DayCount struct {
	Date  string `json:"date"` // YYYY-MM-DD
	Count int    `json:"count"`
}

// Overview summarises the archive: per-day counts in loc (newest first),
// total bytes, the time span, the items saved within window of the newest one
// (at most maxRecent), and how many were saved in each of heat equal slices of
// that window, oldest first, counted without the maxRecent cap.
type Overview struct {
	Count  int        `json:"count"`
	Bytes  int64      `json:"bytes"`
	First  time.Time  `json:"first"`
	Last   time.Time  `json:"last"`
	Days   []DayCount `json:"days"`
	Recent []Item     `json:"recent"`
	Heat   []int      `json:"heat"`
}

func (s *Store) Overview(window time.Duration, heat, maxRecent int, loc *time.Location) Overview {
	s.mu.RLock()
	defer s.mu.RUnlock()
	o := Overview{Count: len(s.items), Days: []DayCount{}, Recent: []Item{}, Heat: make([]int, heat)}
	if len(s.items) == 0 {
		return o
	}
	o.Last, o.First = s.items[0].Time, s.items[len(s.items)-1].Time
	since := o.Last.Add(-window)
	for _, it := range s.items {
		o.Bytes += it.Size
		day := it.Time.In(loc).Format("2006-01-02")
		if n := len(o.Days); n > 0 && o.Days[n-1].Date == day {
			o.Days[n-1].Count++
		} else {
			o.Days = append(o.Days, DayCount{Date: day, Count: 1})
		}
		if it.Time.Before(since) {
			continue
		}
		if len(o.Recent) < maxRecent {
			o.Recent = append(o.Recent, it)
		}
		if heat > 0 {
			// The newest item sits exactly on the window's end; it belongs to the last slice.
			o.Heat[min(int(it.Time.Sub(since)*time.Duration(heat)/window), heat-1)]++
		}
	}
	return o
}
