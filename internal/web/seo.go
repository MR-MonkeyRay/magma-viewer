package web

import (
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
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

type sitemapURLSet struct {
	XMLName xml.Name     `xml:"urlset"`
	Xmlns   string       `xml:"xmlns,attr"`
	URLs    []sitemapURL `xml:"url"`
}

type sitemapURL struct {
	Loc     string `xml:"loc"`
	LastMod string `xml:"lastmod,omitempty"`
}

func (s *Server) handleSitemap(w http.ResponseWriter, r *http.Request) {
	base := s.siteBase(r)
	if s.noIndex() || base == "" || s.boards == nil {
		http.NotFound(w, r)
		return
	}
	public := s.boards.List(false)
	var latest time.Time
	for _, b := range public {
		if b.Latest.After(latest) {
			latest = b.Latest
		}
	}
	urls := []sitemapURL{
		{Loc: base + "/", LastMod: formatLastMod(latest)},
		{Loc: base + "/docs"},
	}
	if len(public) > 1 {
		for _, b := range public {
			urls = append(urls, sitemapURL{
				Loc:     base + "/?board=" + url.QueryEscape(b.ID),
				LastMod: formatLastMod(b.Latest),
			})
		}
	}
	body, err := xml.MarshalIndent(sitemapURLSet{
		Xmlns: "http://www.sitemaps.org/schemas/sitemap/0.9",
		URLs:  urls,
	}, "", "  ")
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = io.WriteString(w, xml.Header)
	_, _ = w.Write(body)
	_, _ = io.WriteString(w, "\n")
}

func formatLastMod(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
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
