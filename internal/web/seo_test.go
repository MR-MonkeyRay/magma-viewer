package web

import (
	"net/http"
	"net/http/httptest"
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
