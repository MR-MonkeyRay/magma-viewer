package web

import (
	"net/http"
	"strings"
)

func (s *Server) noIndex() bool {
	return s.cfg != nil && s.cfg.SEO.NoIndex
}

// robotsTag marks non-public or non-page endpoints as noindex so search engines
// keep admin pages, JSON APIs, downloads and health checks out of results.
func (s *Server) robotsTag(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.noIndex() {
			w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		} else if isNoIndexPath(r.URL.Path) {
			w.Header().Set("X-Robots-Tag", "noindex")
		}
		h.ServeHTTP(w, r)
	})
}

func isNoIndexPath(p string) bool {
	return strings.HasPrefix(p, "/api/") ||
		strings.HasPrefix(p, "/download/") ||
		p == "/healthz" ||
		p == "/readyz" ||
		p == "/admin" ||
		p == "/admin.html" ||
		strings.HasPrefix(p, "/admin/")
}
