package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"magma-viewer/internal/config"
)

func newSEOTestServer(t *testing.T, seo config.SEO) *Server {
	t.Helper()
	srv, _, _ := newTestWebServer(t, &config.Config{
		Admin: config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour},
		Magma: config.Magma{Timeout: time.Second},
		SEO:   seo,
	}, true)
	return srv
}

func TestRobotsTagHeader(t *testing.T) {
	srv := newSEOTestServer(t, config.SEO{})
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

	noIdxSrv := newSEOTestServer(t, config.SEO{NoIndex: true})
	w := httptest.NewRecorder()
	noIdxSrv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := w.Header().Get("X-Robots-Tag"); got != "noindex, nofollow" {
		t.Fatalf("noindex /: X-Robots-Tag = %q, want %q", got, "noindex, nofollow")
	}
}

func TestRobotsTxt(t *testing.T) {
	srv := newSEOTestServer(t, config.SEO{})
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

	baseSrv := newSEOTestServer(t, config.SEO{BaseURL: "https://canonical.example"})
	r = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/robots.txt", nil)
	w = httptest.NewRecorder()
	baseSrv.Handler().ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), "Sitemap: https://canonical.example/sitemap.xml\n") {
		t.Fatalf("base_url override missing: %q", w.Body.String())
	}

	noIdxSrv := newSEOTestServer(t, config.SEO{BaseURL: "https://canonical.example", NoIndex: true})
	r = httptest.NewRequest(http.MethodGet, "http://viewer.example/robots.txt", nil)
	w = httptest.NewRecorder()
	noIdxSrv.Handler().ServeHTTP(w, r)
	wantNoIdx := "User-agent: *\nDisallow: /\n"
	if w.Body.String() != wantNoIdx {
		t.Fatalf("noindex body = %q, want %q", w.Body.String(), wantNoIdx)
	}
}
