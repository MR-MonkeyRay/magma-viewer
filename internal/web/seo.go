package web

import (
	"io"
	"net/http"
	"strings"
)

func (s *Server) noIndex() bool {
	return s.cfg != nil && s.cfg.SEO.NoIndex
}

func (s *Server) siteBase(r *http.Request) string {
	if s.cfg != nil && s.cfg.SEO.BaseURL != "" {
		return s.cfg.SEO.BaseURL
	}
	if r.Host == "" || len(r.Host) > v1MaxHost {
		return ""
	}
	if s.auth != nil && s.auth.isHTTPS(r) {
		return "https://" + r.Host
	}
	return "http://" + r.Host
}

func (s *Server) handleRobots(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	if s.noIndex() {
		_, _ = io.WriteString(w, "User-agent: *\nDisallow: /\n")
		return
	}
	var b strings.Builder
	b.WriteString("User-agent: *\nDisallow: /download/\n")
	if base := s.siteBase(r); base != "" {
		b.WriteString("\nSitemap: ")
		b.WriteString(base)
		b.WriteString("/sitemap.xml\n")
	}
	_, _ = io.WriteString(w, b.String())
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
