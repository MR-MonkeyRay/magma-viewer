package web

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"magma-viewer/internal/board"
	"magma-viewer/internal/config"
	"magma-viewer/internal/fetcher"
	"magma-viewer/internal/notice"
	"magma-viewer/internal/notify"
	"magma-viewer/internal/store"
)

func TestToken(t *testing.T) {
	a := newAuth("admin", "pw", "secret", time.Hour)
	tok, _ := a.newToken()
	if !a.validToken(tok) {
		t.Fatal("fresh token rejected")
	}
	if a.validToken(tok + "x") {
		t.Fatal("tampered token accepted")
	}
	if newAuth("admin", "pw", "other", time.Hour).validToken(tok) {
		t.Fatal("token accepted with another secret")
	}
	a.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	if a.validToken(tok) {
		t.Fatal("expired token accepted")
	}
}

func openNotices(t *testing.T) *notice.Store {
	t.Helper()
	ns, err := notice.Open(filepath.Join(t.TempDir(), "notices.json"))
	if err != nil {
		t.Fatal(err)
	}
	return ns
}

func newTestWebServer(t *testing.T, cfg *config.Config, ensureLegacy bool) (*Server, *board.Manager, *board.Runtime) {
	t.Helper()
	root := t.TempDir()
	if ensureLegacy {
		if err := os.WriteFile(filepath.Join(root, "legacy.png"), []byte("img"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if cfg.Schedule == "" {
		cfg.Schedule = "* * * * *"
	}
	cfg.Storage = config.Storage{Dir: root, TempDir: t.TempDir()}
	creds := fetcher.NewCredentials(filepath.Join(root, ".state", "cookie.json"))
	boards, err := board.NewManager(board.Options{Root: root, TempDir: cfg.Storage.TempDir, Magma: cfg.Magma, Schedule: cfg.Schedule, Shared: creds})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(boards.Stop)
	var rt *board.Runtime
	if id := boards.LegacyID(); id != "" {
		rt, _, err = boards.Resolve(id)
		if err != nil {
			t.Fatal(err)
		}
	}
	return New(cfg, boards, creds, openNotices(t), fstest.MapFS{}), boards, rt
}

func newTestServer(t *testing.T, n int) (*httptest.Server, string) {
	t.Helper()
	srv, q, _ := newTestServerStore(t, n)
	return srv, q
}

// newTestServerStore serves n tiny images and returns the server, an f=... query naming them all, and the store.
func newTestServerStore(t *testing.T, n int) (*httptest.Server, string, *store.Store) {
	t.Helper()
	root := t.TempDir()
	var names []string
	for i := 0; i < n; i++ {
		name := fmt.Sprintf("20261020-1200%02d_%032d.png", i, i)
		names = append(names, name)
		if err := os.WriteFile(filepath.Join(root, name), []byte("img"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if n == 0 {
		if err := os.MkdirAll(filepath.Join(root, ".state"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, ".state", "fetcher.json"), []byte("{}"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cfg := &config.Config{
		Admin:    config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour},
		Magma:    config.Magma{Timeout: time.Second},
		Schedule: "* * * * *",
		Storage:  config.Storage{Dir: root, TempDir: t.TempDir()},
	}
	creds := fetcher.NewCredentials(filepath.Join(root, ".state", "cookie.json"))
	boards, err := board.NewManager(board.Options{Root: root, TempDir: cfg.Storage.TempDir, Magma: cfg.Magma, Schedule: cfg.Schedule, Shared: creds})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(boards.Stop)
	rt, _, err := boards.Resolve(boards.LegacyID())
	if err != nil {
		t.Fatal(err)
	}
	static := fstest.MapFS{
		"index.html":    {Data: []byte(`<html><script src="app.js"></script></html>`)},
		"app.js":        {Data: []byte("// app\n" + strings.Repeat("console.log('padding so gzip pays off');\n", 20))},
		"fonts/a.woff2": {Data: []byte("font")},
	}
	srv := httptest.NewServer(New(cfg, boards, creds, openNotices(t), static).Handler())
	t.Cleanup(srv.Close)

	q := url.Values{}
	for _, n := range names {
		q.Add("f", n)
	}
	return srv, q.Encode(), rt.Store
}

func login(t *testing.T, base string) *http.Cookie {
	t.Helper()
	resp, err := http.Post(base+"/api/login", "application/json", strings.NewReader(`{"username":"admin","password":"pw"}`))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("login: %v %v", err, resp.Status)
	}
	return resp.Cookies()[0]
}

// get fetches u like a browser on the site's own page would.
func get(t *testing.T, u string, c *http.Cookie) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, u, nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if c != nil {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func zipCount(t *testing.T, resp *http.Response) int {
	t.Helper()
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	return len(zr.File)
}

func TestDownloadLimits(t *testing.T) {
	srv, all11 := newTestServer(t, 11)

	if r := get(t, srv.URL+"/download/zip?"+all11, nil); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("guest 11: %s", r.Status)
	}
	ten := all11[:strings.LastIndex(all11, "&")]
	if r := get(t, srv.URL+"/download/zip?"+ten, nil); r.StatusCode != http.StatusOK || zipCount(t, r) != 10 {
		t.Fatalf("guest 10: %s", r.Status)
	}
	if r := get(t, srv.URL+"/download/all", nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest all: %s", r.Status)
	}
	if r := get(t, srv.URL+"/download/zip?f=../../etc/passwd", nil); r.StatusCode != http.StatusNotFound {
		t.Fatalf("traversal: %s", r.Status)
	}

	c := login(t, srv.URL)
	if r := get(t, srv.URL+"/download/zip?"+all11, c); r.StatusCode != http.StatusOK || zipCount(t, r) != 11 {
		t.Fatalf("admin 11: %s", r.Status)
	}
	if r := get(t, srv.URL+"/download/all", c); r.StatusCode != http.StatusOK || zipCount(t, r) != 11 {
		t.Fatalf("admin all: %s", r.Status)
	}

	r := get(t, srv.URL+"/download/20261020-120000_"+strings.Repeat("0", 32)+".png", nil)
	if r.StatusCode != http.StatusOK || !strings.HasPrefix(r.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("single: %s %s", r.Status, r.Header.Get("Content-Disposition"))
	}
}

func TestLoginRejectsBadPassword(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	resp, _ := http.Post(srv.URL+"/api/login", "application/json", strings.NewReader(`{"username":"admin","password":"bad"}`))
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("got %s", resp.Status)
	}
}

func TestSessionCookieSecure(t *testing.T) {
	cases := []struct {
		name, remote, proto, scheme string
		proxies                     []netip.Prefix
		want                        bool
	}{
		{name: "untrusted peer", remote: "203.0.113.9:4000", proto: "https"},
		{name: "trusted loopback", remote: "127.0.0.1:4000", proto: "https", want: true},
		{name: "excluded peer", remote: "127.0.0.1:4000", proto: "https", proxies: []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}},
		{name: "direct TLS", remote: "203.0.113.9:4000", scheme: "https", want: true},
		{name: "plain HTTP", remote: "127.0.0.1:4000"},
		{name: "normalized protocol", remote: "[::1]:4000", proto: " HTTPS ", want: true},
		{name: "mapped loopback", remote: "[::ffff:127.0.0.1]:4000", proto: "https", want: true},
		{name: "invalid peer", remote: "not-an-ip", proto: "https"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			a := newAuth("admin", "pw", "secret", time.Hour)
			a.proxies = c.proxies
			scheme := c.scheme
			if scheme == "" {
				scheme = "http"
			}
			r := httptest.NewRequest(http.MethodPost, scheme+"://example.com/api/login", nil)
			r.RemoteAddr = c.remote
			r.Header.Set("X-Forwarded-Proto", c.proto)
			w := httptest.NewRecorder()
			a.setSession(w, r)
			cookies := w.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != sessionCookie {
				t.Fatalf("session cookie missing: %v", cookies)
			}
			if got := cookies[0].Secure; got != c.want {
				t.Errorf("Secure = %v, want %v", got, c.want)
			}
		})
	}
}

func TestSchedulePause(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	postAs := func(ct, body string, c *http.Cookie) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/schedule", strings.NewReader(body))
		req.Header.Set("Content-Type", ct)
		if c != nil {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	post := func(body string, c *http.Cookie) *http.Response { return postAs("application/json", body, c) }
	if r := post(`{"paused":true}`, nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest: %s", r.Status)
	}
	c := login(t, srv.URL)
	if r := postAs("text/plain", `{"paused":true}`, c); r.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("form-style post: %s", r.Status)
	}
	if r := post(`{}`, c); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing field: %s", r.Status)
	}
	if r := post(`{"paused":true}`, c); r.StatusCode != http.StatusOK {
		t.Fatalf("admin: %s", r.Status)
	}

	var body struct {
		Task struct {
			Paused bool `json:"paused"`
		} `json:"task"`
	}
	r := get(t, srv.URL+"/api/images", nil)
	defer r.Body.Close()
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !body.Task.Paused {
		t.Fatal("guest list does not report paused task")
	}
}

func TestListReportsNextRunAndVersion(t *testing.T) {
	root := t.TempDir()
	cfg := &config.Config{Magma: config.Magma{Timeout: time.Second}, Schedule: "* * * * *", Storage: config.Storage{Dir: root, TempDir: t.TempDir()}}
	creds := fetcher.NewCredentials(filepath.Join(root, ".state", "cookie.json"))
	boards, err := board.NewManager(board.Options{Root: root, TempDir: cfg.Storage.TempDir, Magma: cfg.Magma, Schedule: cfg.Schedule, Shared: creds})
	if err != nil {
		t.Fatal(err)
	}
	created, err := boards.Create(board.Settings{Name: "test", URL: "http://example.invalid"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	boards.Start(ctx)
	t.Cleanup(func() { cancel(); boards.Stop() })
	s := New(cfg, boards, creds, openNotices(t), fstest.MapFS{})
	s.Version = "1.2.3"
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	var body struct {
		Task struct {
			NextRun time.Time `json:"next_run"`
		} `json:"task"`
		Version string `json:"version"`
	}
	r := get(t, srv.URL+"/api/images", nil)
	defer r.Body.Close()
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if next := boards.NextRun(created.ID); !body.Task.NextRun.Equal(next) || next.IsZero() {
		t.Fatalf("next_run = %v, want non-zero %v", body.Task.NextRun, next)
	}
	if body.Version != "1.2.3" {
		t.Fatalf("version = %q", body.Version)
	}
}

func TestListReportsSyncState(t *testing.T) {
	s, boards, _ := newTestWebServer(t, &config.Config{}, false)
	h := s.Handler()
	now := time.Now()
	for _, tc := range []struct {
		state     string
		from, end time.Time
		paused    bool
	}{
		{"pending", now.Add(24 * time.Hour), time.Time{}, false},
		{"ended", time.Time{}, now.Add(-24 * time.Hour), false},
		{"paused", now.Add(24 * time.Hour), time.Time{}, true},
		{"syncing", time.Time{}, time.Time{}, false},
	} {
		t.Run(tc.state, func(t *testing.T) {
			b, err := boards.Create(board.Settings{
				Name: tc.state, URL: "http://example.invalid/" + tc.state,
				SyncFrom: tc.from, SyncUntil: tc.end,
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := boards.SetPaused(b.ID, tc.paused); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/images?board="+b.ID, nil))
			var body struct {
				Task struct {
					State  string `json:"state"`
					Paused bool   `json:"paused"`
				} `json:"task"`
			}
			if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if rec.Code != http.StatusOK || body.Task.State != tc.state || body.Task.Paused != tc.paused {
				t.Fatalf("images: status %d task %+v, want state %q paused %v", rec.Code, body.Task, tc.state, tc.paused)
			}
			summary, err := boards.Summary(b.ID)
			if err != nil || body.Task.State != summary.State {
				t.Fatalf("task.state %q disagrees with summary.state %q: %v", body.Task.State, summary.State, err)
			}
		})
	}
}

func TestAPIResponsesAreNotCached(t *testing.T) {
	srv, q := newTestServer(t, 2)
	for _, path := range []string{"/api/images", "/api/overview", "/api/status", "/download/zip?" + q} {
		r := get(t, srv.URL+path, nil)
		r.Body.Close()
		if cc := r.Header.Get("Cache-Control"); cc != "no-store" {
			t.Errorf("%s: Cache-Control = %q", path, cc)
		}
	}
}

func TestClientIP(t *testing.T) {
	cases := []struct {
		remote, header, want string
	}{
		{"203.0.113.9:4000", "198.51.100.7", "203.0.113.9"}, // public peer cannot claim another IP
		{"127.0.0.1:4000", "198.51.100.7", "198.51.100.7"},
		{"172.18.0.1:4000", " 2001:db8::1 ", "2001:db8::1"}, // docker bridge gateway
		{"[::1]:4000", "198.51.100.7", "198.51.100.7"},
		{"127.0.0.1:4000", "not-an-ip", "127.0.0.1"},
		{"127.0.0.1:4000", "", "127.0.0.1"},
	}
	a := newAuth("admin", "pw", "", time.Hour)
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodPost, "/api/login", nil)
		r.RemoteAddr = c.remote
		if c.header != "" {
			r.Header.Set("X-Real-IP", c.header)
		}
		if got := a.clientIP(r); got != c.want {
			t.Errorf("clientIP(%s, %q) = %s, want %s", c.remote, c.header, got, c.want)
		}
	}

	// With trusted_proxies set, only those peers may speak for a client.
	a.proxies = []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}
	for remote, want := range map[string]string{"127.0.0.1:1": "198.51.100.7", "172.18.0.1:1": "172.18.0.1", "[::ffff:127.0.0.1]:1": "198.51.100.7"} {
		r := httptest.NewRequest(http.MethodPost, "/api/login", nil)
		r.RemoteAddr = remote
		r.Header.Set("X-Real-IP", "198.51.100.7")
		if got := a.clientIP(r); got != want {
			t.Errorf("trusted 127.0.0.1: clientIP(%s) = %s, want %s", remote, got, want)
		}
	}
}

func TestLoginLimitHoldsUnderConcurrency(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	var wg sync.WaitGroup
	var unauthorized, limited atomic.Int32
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp, err := http.Post(srv.URL+"/api/login", "application/json", strings.NewReader(`{"username":"admin","password":"bad"}`))
			if err != nil {
				t.Error(err)
				return
			}
			resp.Body.Close()
			switch resp.StatusCode {
			case http.StatusUnauthorized:
				unauthorized.Add(1)
			case http.StatusTooManyRequests:
				limited.Add(1)
			}
		}()
	}
	wg.Wait()
	if unauthorized.Load() != loginMaxFailures || limited.Load() != 40-loginMaxFailures {
		t.Fatalf("401=%d 429=%d, want %d guesses checked", unauthorized.Load(), limited.Load(), loginMaxFailures)
	}
}

func TestPasswordChangeEndsSessions(t *testing.T) {
	tok, _ := newAuth("admin", "old", "secret", time.Hour).newToken()
	if newAuth("admin", "new", "secret", time.Hour).validToken(tok) {
		t.Fatal("session survived a password change")
	}
}

func TestZipRejectsFileDeletedBehindIndex(t *testing.T) {
	srv, all, st := newTestServerStore(t, 3)
	gone := st.All()[0].Name
	if err := os.Remove(filepath.Join(st.Dir(), gone)); err != nil {
		t.Fatal(err)
	}

	c := login(t, srv.URL)
	for _, path := range []string{
		"/download/zip?" + all,
		"/download/zip?check=1&" + all,
		"/download/all",
		"/download/all?check=1",
	} {
		r := get(t, srv.URL+path, c)
		body := decode(t, r)
		if r.StatusCode != http.StatusNotFound || body["code"] != "image_not_found" || body["error"] != "图片不存在: "+gone {
			t.Fatalf("%s: %s, %v", path, r.Status, body)
		}
		if r.Header.Get("Content-Disposition") != "" {
			t.Fatalf("%s: error offered as an attachment", path)
		}
	}
	r := get(t, srv.URL+"/img/"+gone, nil)
	r.Body.Close()
	if r.StatusCode != http.StatusNotFound || r.Header.Get("Cache-Control") != "" {
		t.Fatalf("deleted image: %s, Cache-Control %q", r.Status, r.Header.Get("Cache-Control"))
	}
}

func TestZipAbortsWhenFileDisappearsAfterCheck(t *testing.T) {
	s, _, rt := newTestWebServer(t, &config.Config{}, true)
	first := rt.Store.All()[0]
	if err := rt.Store.Import(strings.NewReader("img"), "later.png"); err != nil {
		t.Fatal(err)
	}
	second, ok := rt.Store.Get("later.png")
	if !ok {
		t.Fatal("imported image missing from index")
	}
	items := []store.Item{first, second}
	w := httptest.NewRecorder()
	if !checkZipFiles(w, rt.Store, items) {
		t.Fatal("existing files failed check")
	}
	if err := os.Remove(filepath.Join(rt.Store.Dir(), second.Name)); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if got := recover(); got != http.ErrAbortHandler {
			t.Errorf("panic = %v, want http.ErrAbortHandler", got)
		}
	}()
	s.writeZip(w, httptest.NewRequest(http.MethodGet, "/download/all", nil), rt.ID, rt.Store, "images.zip", items)
}

func TestCrossSiteRequestsRejected(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	c := login(t, srv.URL)
	send := func(method, path, site string, extra ...string) int {
		req, _ := http.NewRequest(method, srv.URL+path, nil)
		req.AddCookie(c)
		if site != "" {
			req.Header.Set("Sec-Fetch-Site", site)
		}
		for i := 0; i+1 < len(extra); i += 2 {
			req.Header.Set(extra[i], extra[i+1])
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if got := send(http.MethodPost, "/api/schedule", "cross-site"); got != http.StatusForbidden {
		t.Errorf("cross-site POST: %d", got)
	}
	if got := send(http.MethodGet, "/download/all", "cross-site"); got != http.StatusForbidden {
		t.Errorf("cross-site download all: %d", got)
	}
	if got := send(http.MethodGet, "/download/all", "same-origin"); got != http.StatusOK {
		t.Errorf("same-origin download all: %d", got)
	}
	// Plain-http origins get no Fetch Metadata: Origin or Referer must prove the request came from here.
	if got := send(http.MethodGet, "/download/all", ""); got != http.StatusForbidden {
		t.Errorf("download all without any origin evidence: %d", got)
	}
	if got := send(http.MethodGet, "/download/all", "", "Referer", "http://evil.example/page"); got != http.StatusForbidden {
		t.Errorf("download all from another site's link: %d", got)
	}
	if got := send(http.MethodGet, "/download/all", "", "Referer", srv.URL+"/"); got != http.StatusOK {
		t.Errorf("download all from our page over http: %d", got)
	}
	if got := send(http.MethodPost, "/api/logout", "same-origin"); got != http.StatusOK {
		t.Errorf("same-origin logout: %d", got)
	}
}

func TestSecurityHeaders(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	r := get(t, srv.URL+"/", nil)
	r.Body.Close()
	for _, h := range []string{"X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Content-Security-Policy"} {
		if r.Header.Get(h) == "" {
			t.Errorf("missing %s", h)
		}
	}
}

func TestOverviewHonoursTimeZone(t *testing.T) {
	srv, _ := newTestServer(t, 1) // saved 2026-10-20 12:00:00 server time
	day := func(tz string) string {
		var body struct {
			Days []struct {
				Date string `json:"date"`
			} `json:"days"`
		}
		r := get(t, srv.URL+"/api/overview?tz="+url.QueryEscape(tz), nil)
		defer r.Body.Close()
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Days) != 1 {
			t.Fatalf("tz %q: %v %v", tz, err, body)
		}
		return body.Days[0].Date
	}
	// 12:00 server time falls on the previous or next day somewhere 13 hours away.
	local := time.Date(2026, 10, 20, 12, 0, 0, 0, time.Local)
	_, off := local.Zone()
	far := off/3600 - 13
	if far < -12 {
		far += 26
	}
	tz := fmt.Sprintf("Etc/GMT%+d", -far) // Etc/GMT signs are inverted
	if got, want := day(tz), local.In(time.FixedZone("", far*3600)).Format("2006-01-02"); got != want || got == "2026-10-20" {
		t.Errorf("%s: %s, want %s", tz, got, want)
	}
	if got, want := day("No/Such_Zone"), local.Format("2006-01-02"); got != want {
		t.Errorf("unknown zone: %s, want server time %s", got, want)
	}
}

func TestNotices(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	send := func(method, path, body string, c *http.Cookie) (*http.Response, map[string]json.RawMessage) {
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if c != nil {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]json.RawMessage
		json.NewDecoder(resp.Body).Decode(&out)
		return resp, out
	}
	public := func() []notice.Notice {
		_, out := send(http.MethodGet, "/api/notices", "", nil)
		var items []notice.Notice
		json.Unmarshal(out["items"], &items)
		return items
	}

	if r, _ := send(http.MethodPost, "/api/notices", `{"title":"x","publish":true}`, nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest create: %s", r.Status)
	}
	if r, _ := send(http.MethodGet, "/api/notices/all", "", nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest list all: %s", r.Status)
	}
	c := login(t, srv.URL)
	if _, out := send(http.MethodGet, "/api/notices/all", "", c); string(out["items"]) != "[]" {
		t.Fatalf("empty list encodes as %s", out["items"])
	}
	if r, out := send(http.MethodPost, "/api/notices", `{"title":"  "}`, c); r.StatusCode != http.StatusBadRequest || string(out["code"]) != `"title_required"` {
		t.Fatalf("blank title: %s %s %s", r.Status, out["code"], out["error"])
	}

	r, out := send(http.MethodPost, "/api/notices", `{"title":"维护","body":"周六"}`, c)
	if r.StatusCode != http.StatusOK {
		t.Fatalf("create draft: %s", r.Status)
	}
	var n notice.Notice
	json.Unmarshal(out["notice"], &n)
	if n.IsPublished() || len(public()) != 0 {
		t.Fatal("draft is public")
	}

	if r, _ := send(http.MethodPut, "/api/notices/"+n.ID, `{"title":"维护","body":"周六","publish":true}`, c); r.StatusCode != http.StatusOK {
		t.Fatalf("publish: %s", r.Status)
	}
	got := public()
	if len(got) != 1 || got[0].Title != "维护" {
		t.Fatalf("public after publish: %+v", got)
	}
	var list struct {
		Notice time.Time `json:"notice"`
	}
	json.NewDecoder(get(t, srv.URL+"/api/images", nil).Body).Decode(&list)
	if !list.Notice.Equal(got[0].Published) {
		t.Fatalf("list reports notice %v, want %v", list.Notice, got[0].Published)
	}

	if r, _ := send(http.MethodPut, "/api/notices/missing", `{"title":"x"}`, c); r.StatusCode != http.StatusNotFound {
		t.Fatalf("update missing: %s", r.Status)
	}
	if r, _ := send(http.MethodDelete, "/api/notices/"+n.ID, "", c); r.StatusCode != http.StatusOK || len(public()) != 0 {
		t.Fatalf("delete: %s", r.Status)
	}
}

// rawGet sends a request with explicit headers; setting Accept-Encoding stops
// the client from decompressing transparently, so encodings stay visible.
func rawGet(t *testing.T, u string, headers ...string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, u, nil)
	req.Header.Set("Accept-Encoding", "identity")
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func TestStaticAssetsRevalidateAndCompress(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	r := rawGet(t, srv.URL+"/")
	etag := r.Header.Get("ETag")
	if r.StatusCode != http.StatusOK || etag == "" || r.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("index: %s etag=%q cache=%q", r.Status, etag, r.Header.Get("Cache-Control"))
	}
	if r := rawGet(t, srv.URL+"/", "If-None-Match", etag); r.StatusCode != http.StatusNotModified {
		t.Fatalf("revalidation: %s", r.Status)
	}
	r = rawGet(t, srv.URL+"/app.js", "Accept-Encoding", "gzip, br")
	if r.Header.Get("Content-Encoding") != "gzip" || !strings.HasPrefix(r.Header.Get("Content-Type"), "text/javascript") {
		t.Fatalf("app.js: encoding %q type %q", r.Header.Get("Content-Encoding"), r.Header.Get("Content-Type"))
	}
	zr, err := gzip.NewReader(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	if body, err := io.ReadAll(zr); err != nil || !strings.HasPrefix(string(body), "// app") {
		t.Fatalf("decompressed body %q: %v", body, err)
	}
	gzEtag := r.Header.Get("ETag")
	if r := rawGet(t, srv.URL+"/app.js", "Accept-Encoding", "gzip", "If-None-Match", gzEtag); r.StatusCode != http.StatusNotModified {
		t.Fatalf("gzip revalidation: %s", r.Status)
	}
	for _, ae := range []string{"gzip;q=0", "gzip; q=0.000", "gzip;\tq=0", "gzip ; q = 0", "br"} {
		if r := rawGet(t, srv.URL+"/app.js", "Accept-Encoding", ae); r.Header.Get("Content-Encoding") != "" {
			t.Errorf("Accept-Encoding %q got gzip", ae)
		}
	}
	// A multipart range reply cannot be gzip-encoded as a whole: ranges come from the plain body.
	r = rawGet(t, srv.URL+"/app.js", "Accept-Encoding", "gzip", "Range", "bytes=0-2,5-8")
	if r.StatusCode != http.StatusPartialContent || r.Header.Get("Content-Encoding") != "" {
		t.Fatalf("multi-range: %s encoding %q", r.Status, r.Header.Get("Content-Encoding"))
	}
	req, _ := http.NewRequest(http.MethodHead, srv.URL+"/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	if resp, err := http.DefaultClient.Do(req); err != nil || resp.StatusCode != http.StatusOK || resp.Header.Get("ETag") != gzEtag {
		t.Fatalf("HEAD: %v %v", err, resp)
	}
	if r := rawGet(t, srv.URL+"/fonts/a.woff2"); !strings.Contains(r.Header.Get("Cache-Control"), "max-age=2592000") {
		t.Fatalf("font cache %q", r.Header.Get("Cache-Control"))
	}
	if r := rawGet(t, srv.URL+"/nope.js"); r.StatusCode != http.StatusNotFound {
		t.Fatalf("missing asset: %s", r.Status)
	}
}

func TestPageLinksAssetsByContentHash(t *testing.T) {
	srv, _ := newTestServer(t, 0)
	page, _ := io.ReadAll(rawGet(t, srv.URL+"/").Body)
	m := regexp.MustCompile(`src="app\.js\?v=([0-9a-f]{16})"`).FindSubmatch(page)
	if m == nil {
		t.Fatalf("page does not version app.js: %s", page)
	}
	if r := rawGet(t, srv.URL+"/app.js?v="+string(m[1])); r.StatusCode != http.StatusOK || r.Header.Get("Cache-Control") != immutable {
		t.Fatalf("current version: %s cache %q", r.Status, r.Header.Get("Cache-Control"))
	}
	// A page from before a release asks for its old version and must not pin the new file.
	if r := rawGet(t, srv.URL+"/app.js?v=0123456789abcdef"); r.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("stale version: cache %q", r.Header.Get("Cache-Control"))
	}
}

func TestAdminAssets(t *testing.T) {
	assets, err := loadAssets(os.DirFS("../../web"))
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{assets: assets}).Handler()
	request := func(target string, headers ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		for i := 0; i+1 < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	page := request("/admin")
	if page.Code != http.StatusOK || !strings.HasPrefix(page.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("admin: %d type %q", page.Code, page.Header().Get("Content-Type"))
	}
	if !strings.Contains(page.Body.String(), `<main id="admin-content"`) || strings.Contains(page.Body.String(), `src="app.js`) {
		t.Fatal("admin page must have its own root and script")
	}
	sum := sha256.Sum256(page.Body.Bytes())
	etag := fmt.Sprintf(`"%x"`, sum[:8])
	if page.Header().Get("Cache-Control") != "no-cache" || page.Header().Get("ETag") != etag {
		t.Fatalf("admin: cache %q etag %q, want %q", page.Header().Get("Cache-Control"), page.Header().Get("ETag"), etag)
	}
	if r := request("/admin", "If-None-Match", etag); r.Code != http.StatusNotModified {
		t.Fatalf("admin revalidation: %d", r.Code)
	}
	if r := request("/admin.html"); r.Code != http.StatusOK || !bytes.Equal(r.Body.Bytes(), page.Body.Bytes()) {
		t.Fatalf("admin.html: %d", r.Code)
	}
	for _, query := range []string{"", "?lang=en&next=%2Fapi%2Fadmin"} {
		if r := request("/admin/" + query); r.Code != http.StatusPermanentRedirect || r.Header().Get("Location") != "/admin"+query {
			t.Errorf("admin slash%s: %d location %q", query, r.Code, r.Header().Get("Location"))
		}
	}
	base, err := url.Parse("http://example.com/admin")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"app.css", "admin.css", "theme.js", "i18n.js", "admin.js"} {
		t.Run(name, func(t *testing.T) {
			plain := request("/" + name)
			if plain.Code != http.StatusOK {
				t.Fatalf("asset: %d", plain.Code)
			}
			sum := sha256.Sum256(plain.Body.Bytes())
			link := fmt.Sprintf("%s?v=%x", name, sum[:8])
			attr := `src="`
			if strings.HasSuffix(name, ".css") {
				attr = `href="`
			}
			if !strings.Contains(page.Body.String(), attr+link+`"`) {
				t.Fatalf("admin page missing hashed link %q", link)
			}
			u, err := base.Parse(link)
			if err != nil {
				t.Fatal(err)
			}
			if r := request(u.RequestURI()); r.Code != http.StatusOK || r.Header().Get("Cache-Control") != immutable {
				t.Fatalf("versioned asset: %d cache %q", r.Code, r.Header().Get("Cache-Control"))
			}
		})
	}
	for _, target := range []string{"/missing", "/admin/missing"} {
		if r := request(target); r.Code != http.StatusNotFound {
			t.Errorf("%s: %d", target, r.Code)
		}
	}
}

func TestAPIResponsesCompressed(t *testing.T) {
	srv, _ := newTestServer(t, 3)
	r := rawGet(t, srv.URL+"/api/overview", "Accept-Encoding", "gzip")
	if r.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("overview not compressed: %v", r.Header)
	}
	zr, err := gzip.NewReader(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	var o struct{ Count int }
	if err := json.NewDecoder(zr).Decode(&o); err != nil || o.Count != 3 {
		t.Fatalf("decoded %+v %v", o, err)
	}
	if r := rawGet(t, srv.URL+"/api/overview"); r.Header.Get("Content-Encoding") != "" {
		t.Fatal("compressed for a client that did not ask")
	}
}

func TestOverviewCacheFollowsIndex(t *testing.T) {
	srv, _, st := newTestServerStore(t, 2)
	count := func() int {
		var o struct{ Count int }
		r := get(t, srv.URL+"/api/overview?tz=UTC", nil)
		defer r.Body.Close()
		json.NewDecoder(r.Body).Decode(&o)
		return o.Count
	}
	if n := count(); n != 2 {
		t.Fatalf("count %d", n)
	}

	st.Import(strings.NewReader("img"), "20261021-120000_"+strings.Repeat("f", 32)+".png")
	if n := count(); n != 3 {
		t.Fatalf("cached overview served after a new image: count %d", n)
	}
}

func TestImageCacheHeaders(t *testing.T) {
	srv, _, st := newTestServerStore(t, 1)
	os.WriteFile(filepath.Join(st.Dir(), "manual.png"), []byte("img"), 0o644)
	st.Rescan()
	canonical := st.All()[1].Name // the hand-dropped file sorts first by its fresh mtime
	if r := rawGet(t, srv.URL+"/img/"+canonical); !strings.Contains(r.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("archived image: %q", r.Header.Get("Cache-Control"))
	}
	if r := rawGet(t, srv.URL+"/img/manual.png"); r.Header.Get("Cache-Control") != "public, max-age=86400" {
		t.Fatalf("hand-dropped image: %q", r.Header.Get("Cache-Control"))
	}
}

func TestThumbFallbackCacheHeaders(t *testing.T) {
	srv, _, st := newTestServerStore(t, 0)
	// Block writes even as root, before the image can be warmed.
	thumbs := filepath.Join(st.Dir(), ".thumbs")
	if err := os.Remove(thumbs); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(thumbs, nil, 0o644); err != nil {
		t.Fatal(err)
	}

	const name = "20261020-120000_0123456789abcdef0123456789abcdef.png"
	var original bytes.Buffer
	if err := png.Encode(&original, image.NewGray(image.Rect(0, 0, 1601, 16))); err != nil {
		t.Fatal(err)
	}
	if err := st.Import(bytes.NewReader(original.Bytes()), name); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-time.Hour)
	if err := os.Chtimes(filepath.Join(st.Dir(), name), past, past); err != nil {
		t.Fatal(err)
	}

	var modified string
	for _, route := range []string{"/thumb/", "/preview/"} {
		r := rawGet(t, srv.URL+route+name)
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		if r.StatusCode != http.StatusOK || !bytes.Equal(body, original.Bytes()) {
			t.Fatalf("%s fallback: %s, want 200 with original PNG", route, r.Status)
		}
		if cache := r.Header.Get("Cache-Control"); cache != "no-cache" {
			t.Errorf("%s fallback: Cache-Control = %q, want no-cache", route, cache)
		}
		if route == "/thumb/" {
			modified = r.Header.Get("Last-Modified")
			if modified != past.UTC().Format(http.TimeFormat) {
				t.Fatalf("thumb fallback: Last-Modified = %q", modified)
			}
		}
	}
	if r := rawGet(t, srv.URL+"/img/"+name); r.StatusCode != http.StatusOK || r.Header.Get("Cache-Control") != immutable {
		t.Fatalf("original: %s, cache=%q", r.Status, r.Header.Get("Cache-Control"))
	}

	if err := os.Remove(thumbs); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(thumbs, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, r := range []*http.Response{
		rawGet(t, srv.URL+"/thumb/"+name, "If-Modified-Since", modified),
		rawGet(t, srv.URL+"/preview/"+name),
	} {
		if r.StatusCode != http.StatusOK || r.Header.Get("Content-Type") != "image/jpeg" || r.Header.Get("Cache-Control") != immutable {
			t.Errorf("%s after recovery: %s, type=%q cache=%q", r.Request.URL.Path, r.Status, r.Header.Get("Content-Type"), r.Header.Get("Cache-Control"))
		}
	}
}

func TestZoneAliasesNotCached(t *testing.T) {
	cfg := &config.Config{Admin: config.Admin{Username: "a", Password: "b", SessionTTL: time.Hour}}
	s, _, _ := newTestWebServer(t, cfg, true)
	h := s.Handler()
	for _, tz := range []string{"Europe/Paris", "Europe/./Paris", "Europe//Paris", "./Europe/Paris"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/overview?tz="+url.QueryEscape(tz), nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d", tz, rec.Code)
		}
	}
	n := 0
	s.zones.Range(func(k, _ any) bool { n++; return true })
	if n != 1 {
		t.Fatalf("%d zones cached, want only the canonical name", n)
	}
}

// sendJSON sends a same-origin request with a JSON body.
func sendJSON(t *testing.T, method, u, body string, c *http.Cookie) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, u, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if c != nil {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func decode(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	defer resp.Body.Close()
	var m map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestListAround(t *testing.T) {
	srv, _, st := newTestServerStore(t, 30)
	all := st.All() // newest first
	name := all[5].Name
	for _, tc := range []struct {
		sort string
		page float64
	}{{"desc", 1}, {"asc", 3}} {
		m := decode(t, get(t, srv.URL+"/api/images?size=12&sort="+tc.sort+"&around="+name, nil))
		if m["focus"] != name || m["page"] != tc.page {
			t.Fatalf("%s: focus %v page %v, want %s page %v", tc.sort, m["focus"], m["page"], name, tc.page)
		}
	}
	name = all[15].Name
	m := decode(t, get(t, srv.URL+"/api/images?size=12&around="+name, nil))
	if m["focus"] != name || m["page"] != 2.0 {
		t.Fatalf("desc mid: focus %v page %v", m["focus"], m["page"])
	}
	m = decode(t, get(t, srv.URL+"/api/images?size=12&page=2&around=nope.png", nil))
	if m["focus"] != "" || m["page"] != 2.0 {
		t.Fatalf("unknown name: focus %v page %v", m["focus"], m["page"])
	}
}

func TestListDate(t *testing.T) {
	t.Setenv("TZ", "UTC") // the store parses file names in the TZ recorded at creation
	srv, _, st := newTestServerStore(t, 3)
	older := "20261018-100000_" + strings.Repeat("a", 32) + ".png"
	newer := "20261022-100000_" + strings.Repeat("b", 32) + ".png"
	for _, n := range []string{older, newer} {
		if err := st.Import(strings.NewReader("img"), n); err != nil {
			t.Fatal(err)
		}
	}
	day := st.All()[1].Name   // newest of 2026-10-20
	first := st.All()[3].Name // earliest of 2026-10-20
	for _, tc := range []struct{ query, focus string }{
		{"date=2026-10-20&sort=desc", day},
		{"date=2026-10-20&sort=asc", first},
		{"date=2026-10-19&sort=desc", older},
		{"date=2026-10-19&sort=asc", first},
		{"date=2026-10-01&sort=desc", older},
		{"date=2026-10-01&sort=asc", older},
		{"date=2026-12-01&sort=desc", newer},
		{"date=2026-12-01&sort=asc", newer},
		{"date=garbage&sort=desc", ""},
		{"date=2026-13-45&sort=asc", ""},
	} {
		m := decode(t, get(t, srv.URL+"/api/images?size=12&tz=UTC&"+tc.query, nil))
		if m["focus"] != tc.focus {
			t.Errorf("%s: focus %v, want %q", tc.query, m["focus"], tc.focus)
		}
	}
}

func TestListDateBoundaries(t *testing.T) {
	t.Setenv("TZ", "UTC")
	// UTC file times for local 23:30 the night before, the first instant
	// of the day, 23:30 that evening, and 00:30 the next day.
	for _, tc := range []struct{ zone, date, before, first, last, after string }{
		{"America/Santiago", "2026-09-06", "20260906-033000", "20260906-040000", "20260907-023000", "20260907-033000"},
		{"Africa/Cairo", "2026-04-24", "20260423-213000", "20260423-220000", "20260424-203000", "20260424-213000"},
		{"Asia/Shanghai", "2026-09-06", "20260905-153000", "20260905-160000", "20260906-153000", "20260906-163000"},
	} {
		t.Run(tc.zone, func(t *testing.T) {
			s, boards, _ := newTestWebServer(t, &config.Config{}, false)
			b := createBoard(t, boards, "Dates", false)
			rt, _, err := boards.Resolve(b.ID)
			if err != nil {
				t.Fatal(err)
			}
			suffix := "_" + strings.Repeat("a", 32) + ".png"
			for _, stamp := range []string{tc.before, tc.first, tc.last, tc.after} {
				if err := rt.Store.Import(strings.NewReader("img"), stamp+suffix); err != nil {
					t.Fatal(err)
				}
			}
			h := s.Handler()
			for _, order := range []struct{ sort, want string }{{"asc", tc.first}, {"desc", tc.last}} {
				target := "/api/images?board=" + b.ID + "&date=" + tc.date + "&tz=" + tc.zone + "&sort=" + order.sort
				w := httptest.NewRecorder()
				h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
				m := decode(t, w.Result())
				if m["focus"] != order.want+suffix || m["page"] != 1.0 {
					t.Errorf("%s: focus %v page %v, want %s page 1", order.sort, m["focus"], m["page"], order.want+suffix)
				}
			}
		})
	}
}

func TestReadyz(t *testing.T) {
	s, _, rt := newTestWebServer(t, &config.Config{}, true)
	handler := s.Handler()
	probe := func(want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/readyz", nil))
		if w.Code != want {
			t.Fatalf("readyz status = %d, want %d: %s", w.Code, want, w.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body["ok"] != (want == http.StatusOK) || body["storage_writable"] != body["ok"] || body["boards"] != float64(1) {
			t.Fatalf("readyz body = %v", body)
		}
		return w.Body.String()
	}
	expire := func() {
		s.ready.mu.Lock()
		s.ready.expires = time.Now().Add(-time.Second)
		s.ready.mu.Unlock()
	}
	healthy := probe(http.StatusOK)
	// A file in place of the temp directory makes any new storage probe fail,
	// including when tests run as root.
	tmp := filepath.Join(rt.Store.Dir(), ".state", "tmp")
	if err := os.Rename(tmp, tmp+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tmp, []byte("blocked"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := probe(http.StatusOK); got != healthy {
		t.Fatalf("cached healthy response changed: %s", got)
	}
	expire()
	unhealthy := probe(http.StatusServiceUnavailable)
	if err := os.Remove(tmp); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp+".saved", tmp); err != nil {
		t.Fatal(err)
	}
	if got := probe(http.StatusServiceUnavailable); got != unhealthy {
		t.Fatalf("cached unhealthy response changed: %s", got)
	}
	expire()
	probe(http.StatusOK)
}

func TestSetCookie(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	if r := sendJSON(t, http.MethodPut, srv.URL+"/api/cookie", `{"cookie":"AUTH_TOKEN=abc"}`, nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest: %s", r.Status)
	}
	c := login(t, srv.URL)
	r := sendJSON(t, http.MethodPut, srv.URL+"/api/cookie", `{"cookie":"AUTH_TOKEN=abc"}`, c)
	if r.StatusCode != http.StatusOK {
		t.Fatalf("valid cookie: %s", r.Status)
	}
	if ck := decode(t, r); ck["source"] != "page" {
		t.Fatalf("cookie info: %v", ck)
	}
	r = sendJSON(t, http.MethodPut, srv.URL+"/api/cookie", `{"cookie":"a\nb"}`, c)
	if r.StatusCode != http.StatusBadRequest || decode(t, r)["code"] != "invalid_cookie" {
		t.Fatalf("newline cookie: %s", r.Status)
	}
}

func TestHandleFetchConflicts(t *testing.T) {
	newServer := func(t *testing.T, magma config.Magma) (*Server, *fetcher.Fetcher) {
		t.Helper()
		cfg := &config.Config{Magma: magma}
		s, _, rt := newTestWebServer(t, cfg, true)
		return s, rt.Fetcher
	}
	check := func(t *testing.T, s *Server, code, message string) {
		t.Helper()
		rec := httptest.NewRecorder()
		s.handleFetch(rec, httptest.NewRequest(http.MethodPost, "/api/fetch", nil))
		if rec.Code != http.StatusConflict {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusConflict)
		}
		var body map[string]any
		if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body["code"] != code || body["error"] != message {
			t.Fatalf("body = %v", body)
		}
	}

	t.Run("no URL", func(t *testing.T) {
		s, _ := newServer(t, config.Magma{Timeout: time.Second})
		check(t, s, "no_url", "未设置画板地址")
	})
	t.Run("inactive", func(t *testing.T) {
		s, f := newServer(t, config.Magma{Timeout: time.Second})
		f.URL = func() string { return "http://example.invalid" }
		f.Active = func() bool { return false }
		check(t, s, "board_inactive", "画板当前不可抓取")
	})
	t.Run("busy", func(t *testing.T) {
		s, f := newServer(t, config.Magma{Timeout: time.Second})
		f.URL = func() string { return "http://example.invalid" }
		entered := make(chan struct{})
		release := make(chan struct{})
		var once sync.Once
		f.Active = func() bool {
			once.Do(func() {
				close(entered)
				<-release
			})
			return false
		}
		done := make(chan struct{})
		go func() {
			defer close(done)
			_, _ = f.Run(context.Background())
		}()
		<-entered
		check(t, s, "board_busy", "正在抓取，请稍后再试")
		close(release)
		<-done
	})
}

func postZip(t *testing.T, base, form string, c *http.Cookie) *http.Response {
	t.Helper()
	return postForm(t, base+"/download/zip", form, c)
}

func postForm(t *testing.T, u, form string, c *http.Cookie) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, u, strings.NewReader(form))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if c != nil {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestZipFormPost(t *testing.T) {
	srv, all11 := newTestServer(t, 11)
	ten := all11[:strings.LastIndex(all11, "&")]
	if r := postZip(t, srv.URL, ten, nil); r.StatusCode != http.StatusOK || zipCount(t, r) != 10 {
		t.Fatalf("guest 10: %s", r.Status)
	}
	if r := postZip(t, srv.URL, all11, nil); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("guest 11: %s", r.Status)
	}
	if r := postZip(t, srv.URL, all11, login(t, srv.URL)); r.StatusCode != http.StatusOK || zipCount(t, r) != 11 {
		t.Fatalf("admin 11: %s", r.Status)
	}
}

func TestZipCheck(t *testing.T) {
	srv, all11 := newTestServer(t, 11)
	ten := all11[:strings.LastIndex(all11, "&")]
	if r := get(t, srv.URL+"/download/zip?check=1&"+ten, nil); r.StatusCode != http.StatusNoContent || r.Header.Get("Content-Disposition") != "" {
		t.Fatalf("guest 10: %s", r.Status)
	}
	if r := get(t, srv.URL+"/download/zip?check=1&"+all11, nil); r.StatusCode != http.StatusBadRequest || decode(t, r)["code"] != "guest_zip_limit" {
		t.Fatalf("guest 11: %s", r.Status)
	}
	if r := postForm(t, srv.URL+"/download/zip?check=1", "f=missing.png", nil); r.StatusCode != http.StatusNotFound || decode(t, r)["code"] != "image_not_found" {
		t.Fatalf("missing: %s", r.Status)
	}
	if r := postForm(t, srv.URL+"/download/zip?check=1", ten, nil); r.StatusCode != http.StatusNoContent {
		t.Fatalf("post 10: %s", r.Status)
	}
	c := login(t, srv.URL)
	if r := get(t, srv.URL+"/download/all?check=1", c); r.StatusCode != http.StatusNoContent {
		t.Fatalf("admin all: %s", r.Status)
	}

	empty, _ := newTestServer(t, 0)
	if r := get(t, empty.URL+"/download/all?check=1", login(t, empty.URL)); r.StatusCode != http.StatusNotFound || decode(t, r)["code"] != "no_images" {
		t.Fatalf("empty all: %s", r.Status)
	}
}

func TestNotifyTestDisabled(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	url := srv.URL + "/api/notify/test"
	req, _ := http.NewRequest(http.MethodPost, url, nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if r, _ := http.DefaultClient.Do(req); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("guest: %s", r.Status)
	}
	req.AddCookie(login(t, srv.URL))
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if r.StatusCode != http.StatusConflict || decode(t, r)["code"] != "notify_disabled" {
		t.Fatalf("unconfigured: %s", r.Status)
	}
}

func TestNotifyTestSends(t *testing.T) {
	got := make(chan map[string]any, 1)
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m map[string]any
		json.NewDecoder(r.Body).Decode(&m)
		got <- m
	}))
	defer hook.Close()
	cfg := &config.Config{Admin: config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour}}
	s, _, _ := newTestWebServer(t, cfg, true)
	s.Notifier = notify.New(config.Notify{Webhook: hook.URL, Format: "json"})
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/notify/test", nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(login(t, srv.URL))
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if r.StatusCode != http.StatusOK {
		t.Fatalf("status %s", r.Status)
	}
	if m := <-got; m["event"] != "test" {
		t.Fatalf("webhook got %v", m)
	}
}

func TestStatusBody(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	c := login(t, srv.URL)
	m := decode(t, get(t, srv.URL+"/api/status", c))
	if _, ok := m["history"].([]any); !ok {
		t.Fatalf("history: %v", m["history"])
	}
	if ck, _ := m["cookie"].(map[string]any); ck["source"] != "none" {
		t.Fatalf("cookie: %v", m["cookie"])
	}
	if m["notify"] != false {
		t.Fatalf("notify: %v", m["notify"])
	}
	d, ok := m["disk"].(map[string]any)
	if !ok || d["free"].(float64) <= 0 || d["total"].(float64) <= 0 {
		t.Fatalf("disk: %v", m["disk"])
	}
}

func TestZipFormPostGuards(t *testing.T) {
	srv, all := newTestServer(t, 2)
	send := func(body, site string) int {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/download/zip", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Sec-Fetch-Site", site)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if got := send(all, "cross-site"); got != http.StatusForbidden {
		t.Errorf("cross-site form: %d", got)
	}
	if got := send("f="+strings.Repeat("x", 2<<20), "same-origin"); got != http.StatusBadRequest {
		t.Errorf("oversized form: %d", got)
	}
}

func TestStatusUsesManagerSummary(t *testing.T) {
	cfg := &config.Config{
		Admin:    config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour},
		Schedule: "* * * * *",
		Storage:  config.Storage{Dir: t.TempDir(), TempDir: t.TempDir()},
	}
	creds := fetcher.NewCredentials(filepath.Join(cfg.Storage.Dir, ".state", "cookie.json"))
	now := time.Date(2035, 1, 1, 0, 0, 0, 0, time.UTC)
	boards, err := board.NewManager(board.Options{
		Root: cfg.Storage.Dir, TempDir: cfg.Storage.TempDir, Schedule: cfg.Schedule,
		Shared: creds, Now: func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(boards.Stop)
	b, err := boards.Create(board.Settings{
		Name: "Window", URL: "http://example.invalid", SyncFrom: now.Add(-time.Hour), SyncUntil: now.Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := boards.SetPaused(b.ID, false); err != nil {
		t.Fatal(err)
	}
	s := New(cfg, boards, creds, openNotices(t), fstest.MapFS{})
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	c := login(t, srv.URL)
	body := decode(t, get(t, srv.URL+"/api/status?board="+b.ID, c))
	if got := body["board"].(map[string]any)["state"]; got != "syncing" {
		t.Fatalf("state = %v, want manager clock's syncing state", got)
	}
}
