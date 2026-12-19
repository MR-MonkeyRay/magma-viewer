package web

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"magma-viewer/internal/config"
)

// getV1 decodes a JSON answer with the wanted status into out and returns its raw body.
func getV1(t *testing.T, u string, status int, out any, headers ...string) string {
	t.Helper()
	resp := rawGet(t, u, headers...)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != status || !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("%s: %s %s, want %d JSON: %s", u, resp.Status, resp.Header.Get("Content-Type"), status, body)
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "no-store" {
		t.Errorf("%s: Cache-Control %q", u, cc)
	}
	if v := resp.Header.Get("Access-Control-Allow-Origin"); v != "" {
		t.Errorf("%s: readable from other sites: %q", u, v)
	}
	if err := json.Unmarshal(body, out); err != nil {
		t.Fatalf("%s: %v: %s", u, err, body)
	}
	return string(body)
}

func TestV1Boards(t *testing.T) {
	cfg := &config.Config{Admin: config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour}}
	s, boards, _ := newTestWebServer(t, cfg, false)
	visible := createBoard(t, boards, "Visible", false)
	hidden := createBoard(t, boards, "Hidden", true)
	rt, _, err := boards.Resolve(visible.ID)
	if err != nil {
		t.Fatal(err)
	}
	name := "20260101-000000_" + strings.Repeat("a", 32) + ".jpg"
	if err := rt.Store.Import(strings.NewReader("img"), name); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	cookie := login(t, srv.URL)

	var list v1Boards
	guest := getV1(t, srv.URL+"/api/v1/boards", http.StatusOK, &list)
	if len(list.Items) != 1 || list.Items[0].ID != visible.ID || list.Items[0].Count != 1 {
		t.Fatalf("boards: %+v", list.Items)
	}
	latest := list.Items[0].Latest
	if latest == nil || latest.Name != name || latest.URL != srv.URL+"/img/"+name+"?board="+visible.ID {
		t.Fatalf("latest: %+v", latest)
	}
	for _, u := range []string{latest.URL, latest.PreviewURL, latest.ThumbURL} {
		if resp := get(t, u, nil); resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "image/") {
			t.Errorf("%s: %s %s", u, resp.Status, resp.Header.Get("Content-Type"))
		}
	}
	// An admin session changes nothing, and nothing about the source board leaks.
	if admin := getV1(t, srv.URL+"/api/v1/boards", http.StatusOK, &list, "Cookie", cookie.String()); admin != guest {
		t.Errorf("admin sees %s, guest %s", admin, guest)
	}
	for _, secret := range []string{"magma.com", "magma_id", "schedule", "cookie", "hidden"} {
		if strings.Contains(guest, secret) {
			t.Errorf("boards reveal %q: %s", secret, guest)
		}
	}

	// A hidden board is unlisted, not protected; without pictures latest is an explicit null.
	var one map[string]any
	getV1(t, srv.URL+"/api/v1/boards/"+hidden.ID, http.StatusOK, &one)
	if v, present := one["latest"]; one["id"] != hidden.ID || one["count"] != 0.0 || v != nil || !present {
		t.Errorf("hidden board: %v", one)
	}
	var page map[string]any
	getV1(t, srv.URL+"/api/v1/boards/"+hidden.ID+"/images", http.StatusOK, &page)
	if items, isList := page["items"].([]any); !isList || len(items) != 0 || page["total"] != 0.0 || page["next"] != nil {
		t.Errorf("empty images: %v", page)
	}
}

func TestV1Images(t *testing.T) {
	t.Setenv("TZ", "Asia/Shanghai") // the pictures are named in this zone, the API answers in UTC
	srv, _, st := newTestServerStore(t, 5)
	late := "20261021-070000_" + strings.Repeat("a", 32) + ".png" // 2026-10-20T23:00:00Z
	if err := st.Import(strings.NewReader("img"), late); err != nil {
		t.Fatal(err)
	}
	u := srv.URL + "/api/v1/boards/default/images"
	all := st.All() // newest first

	// Following next visits every picture once, in both directions.
	for _, order := range []string{"desc", "asc"} {
		var got []string
		next := u + "?limit=2&order=" + order
		for pages := 0; next != ""; pages++ {
			if pages > 5 {
				t.Fatal("next never ends")
			}
			var page v1Images
			body := getV1(t, next, http.StatusOK, &page)
			if page.Board != "default" || page.Total != 6 {
				t.Fatalf("%s: %s", next, body)
			}
			for _, it := range page.Items {
				got = append(got, it.Name)
			}
			next = ""
			if page.Next != nil {
				if next = *page.Next; !strings.Contains(body, next) {
					t.Errorf("next is escaped beyond copying: %s", body)
				}
			}
		}
		for i, name := range got {
			want := all[i]
			if order == "asc" {
				want = all[len(all)-1-i]
			}
			if name != want.Name {
				t.Errorf("%s %d: %s, want %s", order, i, name, want.Name)
			}
		}
		if len(got) != len(all) {
			t.Errorf("%s: %d pictures, want %d", order, len(got), len(all))
		}
	}

	for _, tc := range []struct {
		query string
		total int
	}{
		{"from=2026-10-20&to=2026-10-20", 6}, // days are UTC unless tz says otherwise
		{"from=2026-10-20&to=2026-10-20&tz=Asia/Shanghai", 5},
		{"from=2026-10-21&tz=Asia/Shanghai", 1},
		{"to=2026-10-20T23:00:00Z", 5}, // a time is exclusive
		{"from=2026-10-20T23:00:00Z", 1},
		{"from=2026-10-21T07:00:00%2B08:00", 1},
		{"from=2026-10-21T07:00:00+08:00", 1}, // forgotten escape
		{"from=2027-01-01", 0},
	} {
		var page v1Images
		if getV1(t, u+"?"+tc.query, http.StatusOK, &page); page.Total != tc.total || len(page.Items) != tc.total {
			t.Errorf("%s: total %d items %d, want %d", tc.query, page.Total, len(page.Items), tc.total)
		}
	}
	var page v1Images
	if getV1(t, u+"?limit=1", http.StatusOK, &page); page.Items[0].Time.Format(time.RFC3339) != "2026-10-20T23:00:00Z" {
		t.Errorf("time %v is not UTC", page.Items[0].Time)
	}
	// next carries the whole query along.
	getV1(t, u+"?from=2026-10-20&to=2026-10-20&tz=Asia/Shanghai&order=asc&limit=2", http.StatusOK, &page)
	next, err := url.Parse(*page.Next)
	if err != nil {
		t.Fatal(err)
	}
	q := next.Query()
	for key, want := range map[string]string{"from": "2026-10-20", "to": "2026-10-20", "tz": "Asia/Shanghai", "order": "asc", "limit": "2", "after": page.Items[1].Name} {
		if q.Get(key) != want {
			t.Errorf("next %s = %q, want %q", key, q.Get(key), want)
		}
	}
}

func TestV1Query(t *testing.T) {
	s, _, rt := newTestWebServer(t, &config.Config{}, true)
	h := s.Handler()
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		return w
	}
	const images = "/api/v1/boards/default/images?"
	const latest = "/api/v1/latest?"
	invalid := func(target, key string) {
		t.Helper()
		w := get(target)
		var body map[string]string
		if w.Code != http.StatusBadRequest || json.Unmarshal(w.Body.Bytes(), &body) != nil ||
			body["code"] != "invalid_param" || body["error"] == "" || (key != "" && body["error"] != "参数无效: "+key) {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	for key, value := range map[string]string{
		"from": "2020-01-01", "to": "2030-01-01", "tz": "UTC",
		"order": "asc", "limit": "1", "after": "legacy.png",
	} {
		invalid(images+key+"=", key)
		invalid(images+key+"="+value+"&"+key+"="+value, key)
	}
	invalid(latest+"limit", "limit")
	invalid(latest+"limit=1&%6cimit=2", "limit")
	invalid(images+"tz=Local", "tz")
	invalid(images+"tz=Europe/./Paris", "tz")
	invalid(images+"from=2026-02-29", "from")
	for _, path := range []string{images, latest, "/api/v1/boards?", "/api/v1/boards/default?"} {
		invalid(path+"limit=1&from=%zz", "")
	}
	if s.zone("Local") != time.Local {
		t.Error("legacy zone fallback changed")
	}
	for _, target := range []string{images + "tz=PRC&_=1&_=2&tracking=", latest + "from=&from=&to=x&tz=Local&order=asc&after=gone"} {
		if w := get(target); w.Code != http.StatusOK {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	if w := get(images + "to=0001-01-01T00:00:00Z"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"total":0`) {
		t.Errorf("explicit zero upper bound: %d %s", w.Code, w.Body)
	}

	// An unescaped offset survives the trip through next, even with a special filename.
	name := "z +&#%.png" // sorts before legacy.png even on a filesystem with coarse mtimes
	if err := rt.Store.Import(strings.NewReader("img"), name); err != nil {
		t.Fatal(err)
	}
	w := get(images + "from=2000-01-01T00:00:00+08:00&limit=1&_=1")
	var page v1Images
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || page.Next == nil || len(page.Items) != 1 || page.Items[0].Name != name {
		t.Fatalf("first page: %d %s", w.Code, w.Body)
	}
	if !strings.HasPrefix(*page.Next, "http://example.com"+images) || !strings.Contains(*page.Next, "from=") {
		t.Fatalf("missing host, path or filter: %s", *page.Next)
	}
	w = get(*page.Next)
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || page.Next != nil || len(page.Items) != 1 || page.Items[0].Name != "legacy.png" {
		t.Errorf("last page: %d %s", w.Code, w.Body)
	}
}

func TestV1DayBounds(t *testing.T) {
	s := &Server{}
	for _, tc := range []struct{ zone, date, start, end string }{
		{"America/Sao_Paulo", "2018-11-04", "2018-11-04T03:00:00Z", "2018-11-05T02:00:00Z"},
		{"America/Santiago", "2026-09-06", "2026-09-06T04:00:00Z", "2026-09-07T03:00:00Z"},
		{"Africa/Cairo", "2026-04-24", "2026-04-23T22:00:00Z", "2026-04-24T21:00:00Z"},
		{"Asia/Amman", "2010-10-29", "2010-10-28T21:00:00Z", "2010-10-29T22:00:00Z"}, // midnight twice
		{"UTC", "2024-02-29", "2024-02-29T00:00:00Z", "2024-03-01T00:00:00Z"},
	} {
		day, _ := time.Parse(time.DateOnly, tc.date)
		bounds := func(delta int) (time.Time, time.Time) {
			d := day.AddDate(0, 0, delta).Format(time.DateOnly)
			sel, bad := s.v1Range(url.Values{"tz": {tc.zone}, "from": {d}, "to": {d}})
			if bad != "" {
				t.Fatalf("%s %s: bad %s", tc.zone, d, bad)
			}
			return sel.From, sel.To
		}
		_, prevEnd := bounds(-1)
		start, end := bounds(0)
		nextStart, _ := bounds(1)
		if start.UTC().Format(time.RFC3339) != tc.start || end.UTC().Format(time.RFC3339) != tc.end ||
			!prevEnd.Equal(start) || !nextStart.Equal(end) {
			t.Errorf("%s %s: previous ends %v, got [%v, %v), next starts %v; want [%s, %s)",
				tc.zone, tc.date, prevEnd, start, end, nextStart, tc.start, tc.end)
		}
	}
}

func TestV1Latest(t *testing.T) {
	cfg := &config.Config{Admin: config.Admin{Username: "admin", Password: "pw", SessionTTL: time.Hour}}
	s, boards, _ := newTestWebServer(t, cfg, false)
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	u := srv.URL + "/api/v1/latest"
	var fail map[string]string
	if getV1(t, u, http.StatusNotFound, &fail); fail["code"] != "board_not_found" {
		t.Errorf("no boards: %v", fail)
	}
	// Pictures are saved in this order, so the hidden board holds the newest one of all.
	for i, b := range []struct {
		name   string
		hidden bool
	}{{"Older", false}, {"Newer", false}, {"Hidden", true}} {
		rt, _, err := boards.Resolve(createBoard(t, boards, b.name, b.hidden).ID)
		if err != nil {
			t.Fatal(err)
		}
		for n := range 3 {
			name := fmt.Sprintf("202601%02d-00000%d_%032d.jpg", i+1, n, n)
			if err := rt.Store.Import(strings.NewReader("img"), name); err != nil {
				t.Fatal(err)
			}
		}
	}
	var page v1Images
	getV1(t, u, http.StatusOK, &page)
	if page.BoardName != "Newer" || page.Total != 3 || len(page.Items) != 1 || !strings.HasPrefix(page.Items[0].Name, "20260102-000002") {
		t.Fatalf("latest: %+v", page)
	}
	first, id := page.Items[0].Name, page.Board
	getV1(t, u+"?limit=2", http.StatusOK, &page)
	if len(page.Items) != 2 || page.Items[0].Name != first || page.Next == nil || !strings.HasPrefix(*page.Next, srv.URL+"/api/v1/boards/"+id+"/images?") {
		t.Fatalf("latest two: %+v", page)
	}
	seen := page.Items[1].Name
	if getV1(t, *page.Next, http.StatusOK, &page); len(page.Items) != 1 || page.Items[0].Name >= seen || page.Next != nil {
		t.Errorf("rest: %+v", page)
	}
	if getV1(t, u+"?limit=0", http.StatusBadRequest, &fail); fail["code"] != "invalid_param" {
		t.Errorf("limit=0: %v", fail)
	}
}

// The samples on the docs page must keep the exact shape of real answers.
func TestDocsPage(t *testing.T) {
	assets, err := loadAssets(os.DirFS("../../web"))
	if err != nil {
		t.Fatal(err)
	}
	h := (&Server{assets: assets}).Handler()
	request := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		return w
	}
	if r := request("/docs/?a=1"); r.Code != http.StatusPermanentRedirect || r.Header().Get("Location") != "/docs?a=1" {
		t.Errorf("docs slash: %d %q", r.Code, r.Header().Get("Location"))
	}
	page := request("/docs")
	body := page.Body.String()
	if page.Code != http.StatusOK || !strings.HasPrefix(page.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("docs: %d %q", page.Code, page.Header().Get("Content-Type"))
	}
	for _, name := range []string{"app.css", "docs.css", "docs.js"} {
		if !strings.Contains(body, name+"?v="+assets[name].tag) {
			t.Errorf("docs page links %s without its hash", name)
		}
	}
	for name, v := range map[string]any{"latest": &v1Images{}, "boards": &v1Boards{}, "board": &v1Board{}, "images": &v1Images{}} {
		_, rest, found := strings.Cut(body, `<code data-sample="`+name+`">`)
		sample, _, closed := strings.Cut(rest, "</code>")
		if !found || !closed {
			t.Errorf("no %s sample", name)
			continue
		}
		sample = html.UnescapeString(sample)
		dec := json.NewDecoder(strings.NewReader(sample))
		dec.DisallowUnknownFields()
		if err := dec.Decode(v); err != nil {
			t.Errorf("%s sample: %v", name, err)
			continue
		}
		var got bytes.Buffer
		enc := json.NewEncoder(&got)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(got.String()) != sample {
			t.Errorf("%s sample is not what the API answers:\n%s\nwant\n%s", name, sample, got.String())
		}
	}
}

func TestV1Errors(t *testing.T) {
	srv, _ := newTestServer(t, 1)
	images := "/api/v1/boards/default/images?"
	for _, tc := range []struct {
		path   string
		status int
		code   string
	}{
		{"/api/v1/boards/b-0000000000000000", http.StatusNotFound, "board_not_found"},
		{"/api/v1/boards/b-0000000000000000/images", http.StatusNotFound, "board_not_found"},
		{"/api/v1/boards/", http.StatusNotFound, "not_found"}, // never falls back to some default board
		{"/api/v1/nope", http.StatusNotFound, "not_found"},
		{images + "after=gone.png", http.StatusNotFound, "image_not_found"},
		{images + "limit=0", http.StatusBadRequest, "invalid_param"},
		{images + "limit=1001", http.StatusBadRequest, "invalid_param"},
		{images + "limit=x", http.StatusBadRequest, "invalid_param"},
		{images + "order=newest", http.StatusBadRequest, "invalid_param"},
		{images + "from=yesterday", http.StatusBadRequest, "invalid_param"},
		{images + "to=2026-13-01", http.StatusBadRequest, "invalid_param"},
		{images + "tz=No/Such_Zone", http.StatusBadRequest, "invalid_param"},
		{images + "from=2026-10-21&to=2026-10-20", http.StatusBadRequest, "invalid_param"},
	} {
		var body map[string]string
		if getV1(t, srv.URL+tc.path, tc.status, &body); body["code"] != tc.code || body["error"] == "" {
			t.Errorf("%s: %v, want %s", tc.path, body, tc.code)
		}
	}
}

func TestV1AddressesFollowTheRequest(t *testing.T) {
	s, _, _ := newTestWebServer(t, &config.Config{}, true)
	s.auth.proxies = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	h := s.Handler()
	for _, tc := range []struct{ name, peer, proto, host, want string }{
		{"direct", "203.0.113.9:1", "", "viewer.example.com:8080", "http://viewer.example.com:8080/img/"},
		{"trusted proxy", "10.1.2.3:1", "https", "viewer.example.com", "https://viewer.example.com/img/"},
		{"forged header", "203.0.113.9:1", "https", "viewer.example.com", "http://viewer.example.com/img/"},
		{"oversized host", "203.0.113.9:1", "", strings.Repeat("a", 300), ""},
	} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/boards/default", nil)
		r.RemoteAddr, r.Host = tc.peer, tc.host
		r.Header.Set("X-Forwarded-Proto", tc.proto)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if tc.want == "" {
			if w.Code != http.StatusBadRequest {
				t.Errorf("%s: %d", tc.name, w.Code)
			}
			continue
		}
		var b v1Board
		if err := json.Unmarshal(w.Body.Bytes(), &b); err != nil || b.Latest == nil || !strings.HasPrefix(b.Latest.URL, tc.want) {
			t.Errorf("%s: %s, want %s…", tc.name, w.Body, tc.want)
		}
	}
}
