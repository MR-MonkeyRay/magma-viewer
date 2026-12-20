package web

import (
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"magma-viewer/internal/board"
)

const (
	siteName        = "Magma 画板存档"
	siteDescription = "定时保存 Magma 画板图片的历史存档：按时间浏览快照，回放最近 24 小时的变化，对比前后画面并下载原图。"
	docsTitle       = "API 文档 · Magma 画板存档"
	docsDescription = "Magma 画板存档的公开只读 API：获取公开画板列表、最新图片和图片序列，支持时间范围、排序与翻页，返回 JSON 和图片地址。"
)

var (
	seoMarkerStart = []byte("<!--seo-->")
	seoMarkerEnd   = []byte("<!--/seo-->")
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

type pageMeta struct {
	Title       string
	Description string
	Robots      string
	Canonical   string
	Image       string
	ImageAlt    string
	LD          any
}

func (s *Server) renderPage(r *http.Request, p string, base asset) asset {
	head := renderHead(s.pageMeta(r, p))
	key := p + "\x00" + head

	s.pages.mu.Lock()
	if cached, ok := s.pages.m[key]; ok {
		s.pages.mu.Unlock()
		return cached
	}
	s.pages.mu.Unlock()

	buf := make([]byte, 0, len(base.pre)+len(head)+len(base.post))
	buf = append(buf, base.pre...)
	buf = append(buf, head...)
	buf = append(buf, base.post...)
	rendered := newAsset(p, buf)

	s.pages.mu.Lock()
	if s.pages.m == nil || len(s.pages.m) >= 64 {
		s.pages.m = make(map[string]asset)
	}
	s.pages.m[key] = rendered
	s.pages.mu.Unlock()
	return rendered
}

func (s *Server) pageMeta(r *http.Request, p string) pageMeta {
	base := s.siteBase(r)
	if p == "docs.html" {
		m := pageMeta{
			Title:       docsTitle,
			Description: docsDescription,
		}
		if s.noIndex() {
			m.Robots = "noindex, nofollow"
		} else if base != "" {
			m.Canonical = base + "/docs"
		}
		return m
	}

	m := pageMeta{
		Title:       siteName,
		Description: siteDescription,
	}
	var (
		rt       *board.Runtime
		b        board.Board
		explicit bool
	)
	if s.boards != nil {
		if id := r.URL.Query().Get("board"); id != "" {
			if resolvedRT, resolvedB, err := s.boards.Resolve(id); err != nil {
				m.Robots = "noindex"
			} else {
				rt, b, explicit = resolvedRT, resolvedB, true
				m.Title = b.Name + " · " + siteName
				if count := rt.Store.Count(); count > 0 {
					m.Description = fmt.Sprintf("「%s」的 Magma 画板历史快照，已保存 %d 张。按时间浏览，回放最近 24 小时的变化并下载原图。", b.Name, count)
				} else {
					m.Description = fmt.Sprintf("「%s」的 Magma 画板历史存档，画板有变化时会自动保存到这里。", b.Name)
				}
				if b.Hidden {
					m.Robots = "noindex"
				}
			}
		} else if sid := s.boards.Suggested(false); sid != "" {
			if resolvedRT, resolvedB, err := s.boards.Resolve(sid); err == nil {
				rt, b = resolvedRT, resolvedB
			}
		}
	}

	if s.noIndex() {
		m.Robots = "noindex, nofollow"
	}

	var latest *v1Image
	if rt != nil && base != "" {
		v := newV1Board(base, rt, b)
		if v.Latest != nil {
			latest = v.Latest
			m.Image = latest.PreviewURL
			m.ImageAlt = b.Name + " · " + latest.Time.Format("2006-01-02 15:04 UTC")
		}
	}

	if m.Robots == "" && base != "" {
		if explicit && s.boards != nil && len(s.boards.List(false)) > 1 {
			m.Canonical = base + "/?board=" + url.QueryEscape(b.ID)
		} else {
			m.Canonical = base + "/"
		}
		websiteID := base + "/#website"
		graph := []any{
			map[string]any{
				"@type":       "WebSite",
				"@id":         websiteID,
				"name":        siteName,
				"url":         base + "/",
				"description": siteDescription,
				"inLanguage":  "zh-CN",
			},
		}
		if rt != nil && latest != nil {
			imgObj := map[string]any{
				"@type":        "ImageObject",
				"contentUrl":   latest.URL,
				"thumbnailUrl": latest.PreviewURL,
				"uploadDate":   latest.Time.Format(time.RFC3339),
			}
			if latest.Width > 0 {
				imgObj["width"] = latest.Width
			}
			if latest.Height > 0 {
				imgObj["height"] = latest.Height
			}
			graph = append(graph, map[string]any{
				"@type":              "ImageGallery",
				"name":               b.Name,
				"url":                m.Canonical,
				"description":        m.Description,
				"inLanguage":         "zh-CN",
				"isPartOf":           map[string]string{"@id": websiteID},
				"primaryImageOfPage": imgObj,
			})
		}
		m.LD = map[string]any{
			"@context": "https://schema.org",
			"@graph":   graph,
		}
	}
	return m
}

func renderHead(m pageMeta) string {
	esc := html.EscapeString
	var lines []string
	lines = append(lines, "<title>"+esc(m.Title)+"</title>")
	lines = append(lines, `<meta name="description" content="`+esc(m.Description)+`">`)
	if m.Robots != "" {
		lines = append(lines, `<meta name="robots" content="`+esc(m.Robots)+`">`)
	}
	if m.Canonical != "" {
		lines = append(lines, `<link rel="canonical" href="`+esc(m.Canonical)+`">`)
	}
	lines = append(lines, `<meta property="og:site_name" content="`+esc(siteName)+`">`)
	lines = append(lines, `<meta property="og:type" content="website">`)
	lines = append(lines, `<meta property="og:title" content="`+esc(m.Title)+`">`)
	lines = append(lines, `<meta property="og:description" content="`+esc(m.Description)+`">`)
	lines = append(lines, `<meta property="og:locale" content="zh_CN">`)
	if m.Canonical != "" {
		lines = append(lines, `<meta property="og:url" content="`+esc(m.Canonical)+`">`)
	}
	if m.Image != "" {
		lines = append(lines, `<meta property="og:image" content="`+esc(m.Image)+`">`)
		lines = append(lines, `<meta property="og:image:alt" content="`+esc(m.ImageAlt)+`">`)
		lines = append(lines, `<meta name="twitter:card" content="summary_large_image">`)
	} else {
		lines = append(lines, `<meta name="twitter:card" content="summary">`)
	}
	if m.LD != nil {
		if raw, err := json.Marshal(m.LD); err == nil {
			lines = append(lines, `<script type="application/ld+json">`+string(raw)+`</script>`)
		}
	}
	return strings.Join(lines, "\n")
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
