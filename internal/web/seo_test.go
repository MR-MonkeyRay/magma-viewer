package web

import (
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"strings"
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

	for _, target := range []string{"/api/images", "/admin", "/admin.html", "/admin/", "/download/x", "/healthz", "/readyz"} {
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
	wantNoIdx := "User-agent: *\nDisallow: /\n"
	if w.Body.String() != wantNoIdx {
		t.Fatalf("noindex body = %q, want %q", w.Body.String(), wantNoIdx)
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
}
