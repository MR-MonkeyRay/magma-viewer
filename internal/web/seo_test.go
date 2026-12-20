package web

import (
	"bytes"
	"compress/gzip"
	"crypto/tls"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"magma-viewer/internal/board"
	"magma-viewer/internal/config"
)

func newSEOTestServer(t *testing.T, seo config.SEO) (*Server, *board.Manager) {
	t.Helper()
	srv, boards, _ := newTestWebServer(t, &config.Config{
		Admin: config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour},
		Magma: config.Magma{Timeout: time.Second},
		SEO:   seo,
	}, true)
	return srv, boards
}

func TestRobotsTagHeader(t *testing.T) {
	srv, _ := newSEOTestServer(t, config.SEO{})
	h := srv.Handler()

	for _, target := range []string{"/api/images", "/admin", "/admin.html", "/admin.html/", "/admin/", "/download/x", "/healthz", "/readyz"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		if got := w.Header().Get("X-Robots-Tag"); got != "noindex" {
			t.Errorf("%s: X-Robots-Tag = %q, want %q", target, got, "noindex")
		}
	}

	for _, target := range []string{"/", "/thumb/x", "/img/x", "/preview/x", "/docs"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		if got := w.Header().Get("X-Robots-Tag"); got != "" {
			t.Errorf("%s: X-Robots-Tag = %q, want empty", target, got)
		}
	}

	noIdxSrv, _ := newSEOTestServer(t, config.SEO{NoIndex: true})
	w := httptest.NewRecorder()
	noIdxSrv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := w.Header().Get("X-Robots-Tag"); got != "noindex, nofollow" {
		t.Fatalf("noindex /: X-Robots-Tag = %q, want %q", got, "noindex, nofollow")
	}
}

func TestRobotsTxt(t *testing.T) {
	srv, _ := newSEOTestServer(t, config.SEO{})
	r := httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Fatalf("Content-Type = %q", ct)
	}
	if cc := w.Header().Get("Cache-Control"); cc != "public, max-age=3600" {
		t.Fatalf("Cache-Control = %q", cc)
	}
	want := "User-agent: *\nDisallow: /download/\n\nSitemap: http://viewer.example/sitemap.xml\n"
	if w.Body.String() != want {
		t.Fatalf("body = %q, want %q", w.Body.String(), want)
	}

	baseSrv, _ := newSEOTestServer(t, config.SEO{BaseURL: "https://canonical.example"})
	r = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/robots.txt", nil)
	w = httptest.NewRecorder()
	baseSrv.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "Sitemap: https://canonical.example/sitemap.xml\n") {
		t.Fatalf("base_url override missing: %q", w.Body.String())
	}

	noIdxSrv, _ := newSEOTestServer(t, config.SEO{BaseURL: "https://canonical.example", NoIndex: true})
	r = httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
	w = httptest.NewRecorder()
	noIdxSrv.Handler().ServeHTTP(w, r)
	wantNoIdx := "User-agent: *\nDisallow: /download/\n"
	if w.Body.String() != wantNoIdx {
		t.Fatalf("noindex body = %q, want %q", w.Body.String(), wantNoIdx)
	}

	// Malformed/CR-LF Host headers must not inject directives into robots.txt.
	for _, badHost := range []string{"a.example\nDisallow: /", ":8080", "a:b:c", "evil.com:99999"} {
		r = httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
		r.Host = badHost
		w = httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		if got := w.Body.String(); got != "User-agent: *\nDisallow: /download/\n" {
			t.Errorf("badHost %q: body = %q, want no Sitemap line", badHost, got)
		}
	}

	// Trusted proxy X-Forwarded-Proto produces https Sitemap and Vary header; untrusted peer is ignored.
	r = httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
	r.RemoteAddr = "127.0.0.1:12345"
	r.Header.Set("X-Forwarded-Proto", "https")
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "Sitemap: https://viewer.example/sitemap.xml\n") {
		t.Fatalf("trusted X-Forwarded-Proto missing https: %q", w.Body.String())
	}
	if !strings.Contains(w.Header().Get("Vary"), "X-Forwarded-Proto") {
		t.Fatalf("expected Vary: X-Forwarded-Proto, got %q", w.Header().Get("Vary"))
	}

	r = httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
	r.RemoteAddr = "203.0.113.10:12345"
	r.Header.Set("X-Forwarded-Proto", "https")
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "Sitemap: http://viewer.example/sitemap.xml\n") {
		t.Fatalf("untrusted X-Forwarded-Proto should stay http: %q", w.Body.String())
	}

	// Direct TLS without auth still produces https.
	bare := &Server{}
	r = httptest.NewRequest(http.MethodGet, "https://tls.example/robots.txt", nil)
	r.TLS = &tls.ConnectionState{}
	w = httptest.NewRecorder()
	bare.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "Sitemap: https://tls.example/sitemap.xml\n") {
		t.Fatalf("r.TLS with nil auth should use https: %q", w.Body.String())
	}

	// HEAD returns 200 with Content-Length and empty body.
	r = httptest.NewRequest(http.MethodHead, "http://viewer.example/robots.txt", nil)
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Header().Get("Content-Length") == "" || w.Body.Len() != 0 {
		t.Fatalf("HEAD robots.txt: code=%d cl=%q len=%d", w.Code, w.Header().Get("Content-Length"), w.Body.Len())
	}
}

func TestSitemapXML(t *testing.T) {
	srv, boards := newSEOTestServer(t, config.SEO{})
	h := srv.Handler()

	// Single public board (the migrated legacy board): no ?board= entries.
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://viewer.example/sitemap.xml", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("single board status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/xml") {
		t.Fatalf("Content-Type = %q", ct)
	}
	var set sitemapURLSet
	if err := xml.Unmarshal(w.Body.Bytes(), &set); err != nil {
		t.Fatalf("unmarshal single-board sitemap: %v\n%s", err, w.Body.String())
	}
	if set.Xmlns != "http://www.sitemaps.org/schemas/sitemap/0.9" {
		t.Fatalf("xmlns = %q", set.Xmlns)
	}
	if len(set.URLs) != 2 || set.URLs[0].Loc != "http://viewer.example/" || set.URLs[1].Loc != "http://viewer.example/docs" {
		t.Fatalf("single board urls = %+v", set.URLs)
	}
	if set.URLs[0].LastMod == "" {
		t.Fatalf("home lastmod should be populated when board has images")
	}

	// Add a second public board and a hidden board: only the two public boards appear.
	pub2 := createBoard(t, boards, "Public Two", false)
	hid := createBoard(t, boards, "Secret Board", true)

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://viewer.example/sitemap.xml", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("multi board status = %d, want 200", w.Code)
	}
	set = sitemapURLSet{}
	if err := xml.Unmarshal(w.Body.Bytes(), &set); err != nil {
		t.Fatalf("unmarshal multi-board sitemap: %v", err)
	}
	if len(set.URLs) != 4 {
		t.Fatalf("multi board urls = %+v, want 4 entries", set.URLs)
	}
	body := w.Body.String()
	if !strings.Contains(body, "/?board="+boards.LegacyID()) || !strings.Contains(body, "/?board="+pub2.ID) {
		t.Fatalf("missing public board in sitemap:\n%s", body)
	}
	if strings.Contains(body, hid.ID) {
		t.Fatalf("hidden board leaked into sitemap:\n%s", body)
	}

	// NoIndex returns 404.
	noIdxSrv, _ := newSEOTestServer(t, config.SEO{NoIndex: true})
	w = httptest.NewRecorder()
	noIdxSrv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://viewer.example/sitemap.xml", nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("noindex status = %d, want 404", w.Code)
	}

	// Malformed Host returns 404; HEAD returns 200 with Content-Length and empty body.
	rBad := httptest.NewRequest(http.MethodGet, "http://viewer.example/sitemap.xml", nil)
	rBad.Host = "evil.example\nfoo"
	w = httptest.NewRecorder()
	h.ServeHTTP(w, rBad)
	if w.Code != http.StatusNotFound {
		t.Fatalf("malformed host sitemap status = %d, want 404", w.Code)
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodHead, "http://viewer.example/sitemap.xml", nil))
	if w.Code != http.StatusOK || w.Header().Get("Content-Length") == "" || w.Body.Len() != 0 {
		t.Fatalf("HEAD sitemap.xml: code=%d cl=%q len=%d", w.Code, w.Header().Get("Content-Length"), w.Body.Len())
	}
}

func newSEOPageServer(t *testing.T, seo config.SEO) (*Server, *board.Manager) {
	t.Helper()
	srv, boards := newSEOTestServer(t, seo)
	assets, err := loadAssets(os.DirFS("../../web"))
	if err != nil {
		t.Fatal(err)
	}
	srv.assets = assets
	return srv, boards
}

func TestPageHeadSEO(t *testing.T) {
	srv, boards := newSEOPageServer(t, config.SEO{})
	h := srv.Handler()

	req := func(target, host string, headers ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		r.Host = host
		for i := 0; i+1 < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	// Home page: canonical, og:image, twitter:card, valid JSON-LD, ETag 304, gzip.
	w := req("/", "example.com")
	if w.Code != http.StatusOK {
		t.Fatalf("/: status = %d", w.Code)
	}
	body := w.Body.String()
	if !strings.Contains(body, `<link rel="canonical" href="http://example.com/">`) {
		t.Fatalf("missing home canonical:\n%s", body)
	}
	if !strings.Contains(body, `<meta property="og:image" content="http://example.com/preview/`) {
		t.Fatalf("missing og:image preview:\n%s", body)
	}
	if !strings.Contains(body, `<meta name="twitter:card" content="summary_large_image">`) {
		t.Fatalf("expected summary_large_image card")
	}
	if strings.Contains(body, "<!--seo-->") || strings.Contains(body, "<!--/seo-->") {
		t.Fatalf("rendered page should not retain seo markers")
	}

	const ldPrefix = `<script type="application/ld+json">`
	start := strings.Index(body, ldPrefix)
	if start < 0 {
		t.Fatal("missing JSON-LD script block")
	}
	rest := body[start+len(ldPrefix):]
	end := strings.Index(rest, `</script>`)
	if end < 0 {
		t.Fatal("unterminated JSON-LD script block")
	}
	var ld map[string]any
	if err := json.Unmarshal([]byte(rest[:end]), &ld); err != nil {
		t.Fatalf("invalid JSON-LD: %v\n%s", err, rest[:end])
	}
	if ld["@context"] != "https://schema.org" {
		t.Fatalf("unexpected @context: %v", ld["@context"])
	}
	graph, ok := ld["@graph"].([]any)
	if !ok || len(graph) != 2 {
		t.Fatalf("expected WebSite + ImageGallery in @graph, got %#v", ld["@graph"])
	}

	// ETag revalidation gives 304.
	etag := w.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag")
	}
	if r304 := req("/", "example.com", "If-None-Match", etag); r304.Code != http.StatusNotModified {
		t.Fatalf("revalidation status = %d, want 304", r304.Code)
	}

	// Gzip response compresses and decompresses back to the same HTML.
	gzW := req("/", "example.com", "Accept-Encoding", "gzip")
	if gzW.Code != http.StatusOK || gzW.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("gzip: code=%d encoding=%q", gzW.Code, gzW.Header().Get("Content-Encoding"))
	}
	zr, err := gzip.NewReader(gzW.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	unzipped, err := io.ReadAll(zr)
	zr.Close()
	if err != nil || string(unzipped) != body {
		t.Fatalf("gzip content mismatch: err=%v", err)
	}

	// Unknown board: noindex in HTML and X-Robots-Tag header, no canonical, no JSON-LD.
	w = req("/?board=nope", "example.com")
	body = w.Body.String()
	if !strings.Contains(body, `<meta name="robots" content="noindex">`) {
		t.Fatalf("unknown board should be noindex")
	}
	if got := w.Header().Get("X-Robots-Tag"); got != "noindex" {
		t.Fatalf("unknown board X-Robots-Tag = %q, want noindex", got)
	}
	if strings.Contains(body, `rel="canonical"`) || strings.Contains(body, `application/ld+json`) {
		t.Fatalf("unknown board must not have canonical or JSON-LD")
	}

	// Hidden board: noindex in HTML, X-Robots-Tag header (GET/HEAD/304), board name in <title>, no canonical.
	hid := createBoard(t, boards, "Hidden Studio", true)
	w = req("/?board="+hid.ID, "example.com")
	body = w.Body.String()
	if !strings.Contains(body, `<meta name="robots" content="noindex">`) {
		t.Fatalf("hidden board should be noindex")
	}
	if got := w.Header().Get("X-Robots-Tag"); got != "noindex" {
		t.Fatalf("hidden board X-Robots-Tag = %q, want noindex", got)
	}
	if r304 := req("/?board="+hid.ID, "example.com", "If-None-Match", w.Header().Get("ETag")); r304.Code != http.StatusNotModified || r304.Header().Get("X-Robots-Tag") != "noindex" {
		t.Fatalf("hidden board 304: code=%d robots=%q", r304.Code, r304.Header().Get("X-Robots-Tag"))
	}
	rHead := httptest.NewRequest(http.MethodHead, "/?board="+hid.ID, nil)
	rHead.Host = "example.com"
	wHead := httptest.NewRecorder()
	h.ServeHTTP(wHead, rHead)
	if wHead.Code != http.StatusOK || wHead.Header().Get("X-Robots-Tag") != "noindex" {
		t.Fatalf("hidden board HEAD: code=%d robots=%q", wHead.Code, wHead.Header().Get("X-Robots-Tag"))
	}
	if !strings.Contains(body, "<title>Hidden Studio · "+siteName+"</title>") {
		t.Fatalf("hidden board title missing:\n%s", body)
	}
	if strings.Contains(body, `rel="canonical"`) {
		t.Fatalf("hidden board must not have canonical")
	}

	// Hidden board image/thumb/preview endpoints also carry X-Robots-Tag: noindex.
	hidRT, _, err := boards.Resolve(hid.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hidRT.Store.Dir(), "secret.png"), []byte("img"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, imgPath := range []string{"/img/secret.png?board=" + hid.ID, "/thumb/secret.png?board=" + hid.ID, "/preview/secret.png?board=" + hid.ID} {
		wImg := req(imgPath, "example.com")
		if got := wImg.Header().Get("X-Robots-Tag"); got != "noindex" {
			t.Errorf("%s: X-Robots-Tag = %q, want noindex", imgPath, got)
		}
	}

	// Two public boards: explicit board gets canonical with ?board=.
	pub2 := createBoard(t, boards, "Canvas Two", false)
	w = req("/?board="+pub2.ID+"&utm=1", "example.com")
	body = w.Body.String()
	wantCanon := `<link rel="canonical" href="http://example.com/?board=` + pub2.ID + `">`
	if !strings.Contains(body, wantCanon) {
		t.Fatalf("multi-board canonical missing %q", wantCanon)
	}

	// Docs routes both canonicalize to /docs.
	for _, p := range []string{"/docs", "/docs.html"} {
		w = req(p, "example.com")
		if !strings.Contains(w.Body.String(), `<link rel="canonical" href="http://example.com/docs">`) {
			t.Fatalf("%s missing /docs canonical", p)
		}
	}

	// Malicious Host header must be rejected so no unescaped markup or poisoned URLs appear.
	evilHost := `evil.com"><script>alert(1)</script>`
	w = req("/", evilHost)
	body = w.Body.String()
	if strings.Contains(body, `evil.com`) || strings.Contains(body, `<script>alert(1)</script>`) || strings.Contains(body, `rel="canonical"`) {
		t.Fatalf("malformed Host header leaked into rendered head:\n%s", body)
	}

	// Malicious board name must be safely escaped in HTML attributes and JSON-LD.
	evilBoard := createBoard(t, boards, `Evil "Board"</script><script>alert(1)</script>`, false)
	w = req("/?board="+evilBoard.ID, "example.com")
	body = w.Body.String()
	if strings.Contains(body, `<script>alert(1)</script>`) {
		t.Fatalf("unescaped script tag from board name:\n%s", body)
	}
	if !strings.Contains(body, `Evil &#34;Board&#34;&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;`) {
		t.Fatalf("expected HTML-escaped board name in head:\n%s", body)
	}

	// BaseURL overrides request Host.
	baseSrv, _ := newSEOPageServer(t, config.SEO{BaseURL: "https://archive.example"})
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.Host = "127.0.0.1:8080"
	w = httptest.NewRecorder()
	baseSrv.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), `<link rel="canonical" href="https://archive.example/">`) {
		t.Fatalf("BaseURL not reflected in canonical:\n%s", w.Body.String())
	}
}

func TestFavicon(t *testing.T) {
	srv, _ := newSEOPageServer(t, config.SEO{})
	h := srv.Handler()

	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/favicon.ico", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("/favicon.ico status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/x-icon") {
		t.Fatalf("/favicon.ico Content-Type = %q", ct)
	}
	if !bytes.HasPrefix(w.Body.Bytes(), []byte{0x00, 0x00, 0x01, 0x00}) {
		t.Fatalf("/favicon.ico missing ICO header")
	}

	for _, p := range []string{"/favicon-96x96.png", "/apple-touch-icon.png"} {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", p, w.Code)
		}
		if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/png") {
			t.Fatalf("%s Content-Type = %q", p, ct)
		}
	}

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/favicon.svg", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("/favicon.svg status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/svg+xml") {
		t.Fatalf("/favicon.svg Content-Type = %q", ct)
	}

	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.Host = "example.com"
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), `rel="apple-touch-icon"`) {
		t.Fatalf("/ missing apple-touch-icon link")
	}
}

func TestPageCacheEvictionAndConcurrency(t *testing.T) {
	srv, _ := newSEOPageServer(t, config.SEO{})
	h := srv.Handler()

	// 70 distinct hosts keep cache bounded at <= 64 via FIFO eviction without flushing.
	for i := 0; i < 70; i++ {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Host = fmt.Sprintf("host-%d.example", i)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), fmt.Sprintf(`href="http://host-%d.example/"`, i)) {
			t.Fatalf("host %d failed: code=%d", i, w.Code)
		}
	}
	srv.pages.mu.Lock()
	mLen, oLen := len(srv.pages.m), len(srv.pages.order)
	srv.pages.mu.Unlock()
	if mLen != maxPageCache || oLen != maxPageCache {
		t.Fatalf("cache sizes: map=%d order=%d, want %d", mLen, oLen, maxPageCache)
	}

	// Concurrent renders stay race-free and keep cache bounded.
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				r := httptest.NewRequest(http.MethodGet, "/", nil)
				r.Host = fmt.Sprintf("worker-%d-%d.example", id, i%10)
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				if w.Code != http.StatusOK {
					t.Errorf("concurrent render status = %d", w.Code)
				}
			}
		}(g)
	}
	wg.Wait()
	srv.pages.mu.Lock()
	mLen, oLen = len(srv.pages.m), len(srv.pages.order)
	srv.pages.mu.Unlock()
	if mLen > maxPageCache || mLen != oLen {
		t.Fatalf("post-concurrency cache invariant violated: map=%d order=%d", mLen, oLen)
	}
}

func TestPageHeadSEOEdgeCases(t *testing.T) {
	// Single public board: explicit ?board=<id> and /index.html both canonicalize to /.
	srv, boards := newSEOPageServer(t, config.SEO{})
	h := srv.Handler()
	for _, target := range []string{"/?board=" + boards.LegacyID(), "/index.html"} {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		r.Host = "single.example"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if !strings.Contains(w.Body.String(), `<link rel="canonical" href="http://single.example/">`) {
			t.Fatalf("%s did not canonicalize to /:\n%s", target, w.Body.String())
		}
	}

	// Board with no images gets summary card, no og:image, and no ImageGallery.
	empty := createBoard(t, boards, "Empty Board", false)
	r := httptest.NewRequest(http.MethodGet, "/?board="+empty.ID, nil)
	r.Host = "single.example"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	body := w.Body.String()
	if !strings.Contains(body, `<meta name="twitter:card" content="summary">`) {
		t.Fatalf("empty board should use summary twitter:card")
	}
	if strings.Contains(body, `property="og:image"`) || strings.Contains(body, `"ImageGallery"`) {
		t.Fatalf("empty board should not emit og:image or ImageGallery")
	}

	// seo.noindex: / and /docs render noindex, nofollow with no canonical and no JSON-LD.
	noIdxSrv, _ := newSEOPageServer(t, config.SEO{NoIndex: true})
	noIdxH := noIdxSrv.Handler()
	for _, target := range []string{"/", "/docs"} {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		r.Host = "private.example"
		w := httptest.NewRecorder()
		noIdxH.ServeHTTP(w, r)
		b := w.Body.String()
		if !strings.Contains(b, `<meta name="robots" content="noindex, nofollow">`) {
			t.Fatalf("noindex %s missing robots meta", target)
		}
		if strings.Contains(b, `rel="canonical"`) || strings.Contains(b, `application/ld+json`) {
			t.Fatalf("noindex %s must not emit canonical or JSON-LD", target)
		}
	}

	// Nil-field Server does not panic on SEO routes.
	assets, err := loadAssets(os.DirFS("../../web"))
	if err != nil {
		t.Fatal(err)
	}
	nilH := (&Server{assets: assets}).Handler()
	for _, tc := range []struct {
		target string
		want   int
	}{
		{"/", http.StatusOK},
		{"/docs", http.StatusOK},
		{"/robots.txt", http.StatusOK},
		{"/sitemap.xml", http.StatusNotFound},
		{"/favicon.ico", http.StatusOK},
	} {
		r := httptest.NewRequest(http.MethodGet, tc.target, nil)
		r.Host = "nil.example"
		w := httptest.NewRecorder()
		nilH.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("nil server %s: code=%d, want %d", tc.target, w.Code, tc.want)
		}
	}
}
