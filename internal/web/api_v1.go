package web

import (
	"bytes"
	"cmp"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"magma-viewer/internal/board"
	"magma-viewer/internal/store"
)

// The public API is read-only and answers everyone alike: it ignores the
// session cookie and returns picture addresses, never picture bytes. It sends
// no CORS headers on purpose: a site kept private by its network would
// otherwise be readable by any web page its visitors have open.

const (
	v1DefaultLimit = 100
	v1MaxLimit     = 1000
	// Every address in a response repeats the Host header, so its size is bounded (a DNS name fits in 253 bytes).
	v1MaxHost = 260
)

type v1Image struct {
	Name       string    `json:"name"`
	Time       time.Time `json:"time"`
	Width      int       `json:"width,omitempty"` // missing when the header is unreadable
	Height     int       `json:"height,omitempty"`
	Bytes      int64     `json:"bytes"`
	URL        string    `json:"url"`
	PreviewURL string    `json:"preview_url"`
	ThumbURL   string    `json:"thumb_url"`
}

type v1Boards struct {
	Items []v1Board `json:"items"`
}

type v1Board struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Count  int      `json:"count"`
	Latest *v1Image `json:"latest"` // null while the board has no pictures
}

// v1Request checks the host and the parameters this endpoint understands.
func (s *Server) v1Request(w http.ResponseWriter, r *http.Request, keys ...string) (string, url.Values, bool) {
	if r.Host == "" || len(r.Host) > v1MaxHost {
		writeError(w, http.StatusBadRequest, "bad_request", "请求格式错误")
		return "", nil, false
	}
	// URL.Query silently discards malformed filters, widening the result.
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_param", "查询参数格式错误")
		return "", nil, false
	}
	for _, key := range keys {
		if values, present := q[key]; present && (len(values) != 1 || values[0] == "") {
			writeError(w, http.StatusBadRequest, "invalid_param", "参数无效: "+key)
			return "", nil, false
		}
	}
	if s.auth.isHTTPS(r) {
		return "https://" + r.Host, q, true
	}
	return "http://" + r.Host, q, true
}

func newV1Image(base, boardID string, it store.Item) v1Image {
	file := url.PathEscape(it.Name) + "?board=" + url.QueryEscape(boardID)
	return v1Image{
		Name: it.Name, Time: it.Time.UTC().Truncate(time.Second), Width: it.W, Height: it.H, Bytes: it.Size,
		URL: base + "/img/" + file, PreviewURL: base + "/preview/" + file, ThumbURL: base + "/thumb/" + file,
	}
}

func newV1Board(base string, rt *board.Runtime, b board.Board) v1Board {
	items, total, _, _ := rt.Store.ListRange(store.Range{Limit: 1})
	out := v1Board{ID: b.ID, Name: b.Name, Count: total}
	if len(items) > 0 {
		latest := newV1Image(base, b.ID, items[0])
		out.Latest = &latest
	}
	return out
}

// writeV1 keeps "&" readable in addresses, so one can be copied straight out of a terminal.
func writeV1(w http.ResponseWriter, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	writeCachedJSON(w, buf.Bytes())
}

func (s *Server) handleV1Boards(w http.ResponseWriter, r *http.Request) {
	base, _, ok := s.v1Request(w, r)
	if !ok {
		return
	}
	out := v1Boards{Items: make([]v1Board, 0)}
	for _, b := range s.boards.List(false) {
		if rt, b, err := s.boards.Resolve(b.ID); err == nil {
			out.Items = append(out.Items, newV1Board(base, rt, b))
		}
	}
	writeV1(w, out)
}

func (s *Server) handleV1Board(w http.ResponseWriter, r *http.Request) {
	base, _, ok := s.v1Request(w, r)
	if !ok {
		return
	}
	rt, b, err := s.boards.Resolve(r.PathValue("id"))
	if err != nil {
		writeBoardError(w, err)
		return
	}
	writeV1(w, newV1Board(base, rt, b))
}

func (s *Server) handleV1Images(w http.ResponseWriter, r *http.Request) {
	base, q, ok := s.v1Request(w, r, "limit", "order", "from", "to", "tz", "after")
	if !ok {
		return
	}
	rt, b, err := s.boards.Resolve(r.PathValue("id"))
	if err != nil {
		writeBoardError(w, err)
		return
	}
	s.writeV1Images(w, base, rt, b, q)
}

// handleV1Latest answers with the newest pictures of the listed board that got
// one last, for callers that know no board ID. Its next stays with that board.
func (s *Server) handleV1Latest(w http.ResponseWriter, r *http.Request) {
	base, q, ok := s.v1Request(w, r, "limit")
	if !ok {
		return
	}
	id := s.boards.Suggested(false)
	if id == "" { // Resolve would take "" for the migrated board, which may be hidden
		writeBoardError(w, board.ErrNotFound)
		return
	}
	rt, b, err := s.boards.Resolve(id)
	if err != nil {
		writeBoardError(w, err)
		return
	}
	s.writeV1Images(w, base, rt, b, url.Values{"limit": {cmp.Or(q.Get("limit"), "1")}})
}

type v1Images struct {
	Board     string    `json:"board"`
	BoardName string    `json:"board_name"`
	Total     int       `json:"total"`
	Items     []v1Image `json:"items"`
	Next      *string   `json:"next"` // null on the last page
}

func (s *Server) writeV1Images(w http.ResponseWriter, base string, rt *board.Runtime, b board.Board, q url.Values) {
	sel, bad := s.v1Range(q)
	if bad != "" {
		writeError(w, http.StatusBadRequest, "invalid_param", "参数无效: "+bad)
		return
	}
	found, total, more, ok := rt.Store.ListRange(sel)
	if !ok {
		writeError(w, http.StatusNotFound, "image_not_found", "after 指定的图片不存在")
		return
	}
	out := v1Images{Board: b.ID, BoardName: b.Name, Total: total, Items: make([]v1Image, 0, len(found))}
	for _, it := range found {
		out.Items = append(out.Items, newV1Image(base, b.ID, it))
	}
	if more {
		follow := url.Values{"after": {found[len(found)-1].Name}}
		for _, key := range []string{"from", "to", "tz", "order", "limit"} {
			if v := q.Get(key); v != "" {
				follow.Set(key, v)
			}
		}
		next := base + "/api/v1/boards/" + url.PathEscape(b.ID) + "/images?" + follow.Encode()
		out.Next = &next
	}
	writeV1(w, out)
}

// v1Range reads the images query; bad names the first parameter that makes no
// sense. Unknown parameters are ignored.
func (s *Server) v1Range(q url.Values) (sel store.Range, bad string) {
	sel.Limit = v1DefaultLimit
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > v1MaxLimit {
			return sel, "limit"
		}
		sel.Limit = n
	}
	switch q.Get("order") {
	case "", "desc":
	case "asc":
		sel.Asc = true
	default:
		return sel, "order"
	}
	loc := time.UTC
	if tz := q.Get("tz"); tz != "" {
		if loc = s.location(tz); loc == nil {
			return sel, "tz"
		}
	}
	var ok bool
	if sel.From, ok = parseV1Time(q.Get("from"), loc, false); !ok {
		return sel, "from"
	}
	if sel.To, ok = parseV1Time(q.Get("to"), loc, true); !ok {
		return sel, "to"
	}
	if q.Has("from") && q.Has("to") && !sel.From.Before(sel.To) {
		return sel, "from >= to"
	}
	if q.Has("to") && sel.To.IsZero() {
		sel.To = sel.To.Add(time.Nanosecond) // store.Range reserves zero for an open end
	}
	sel.After = q.Get("after")
	return sel, ""
}

// parseV1Time reads an RFC 3339 time or a YYYY-MM-DD day in loc; empty is the zero time.
func parseV1Time(v string, loc *time.Location, upper bool) (time.Time, bool) {
	if v == "" {
		return time.Time{}, true
	}
	if day, err := time.Parse(time.DateOnly, v); err == nil {
		if upper {
			day = day.AddDate(0, 0, 1) // advance the calendar date before applying the zone
		}
		return v1DayStart(day, loc), true
	}
	// An unescaped "+08:00" in a query arrives as a space.
	t, err := time.Parse(time.RFC3339, strings.ReplaceAll(v, " ", "+"))
	return t, err == nil
}

// v1DayStart finds the first instant of a civil date (given as midnight UTC).
// Try the offsets in chronological order: midnight can repeat or be skipped.
func v1DayStart(day time.Time, loc *time.Location) time.Time {
	for t := day.Add(-24 * time.Hour).In(loc); ; {
		_, offset := t.Zone()
		midnight := day.Add(-time.Duration(offset) * time.Second)
		if midnight.Before(t) {
			return t // the clock jumped past midnight at this transition
		}
		_, next := t.ZoneBounds()
		if next.IsZero() || midnight.Before(next) {
			return midnight.In(loc)
		}
		t = next
	}
}
