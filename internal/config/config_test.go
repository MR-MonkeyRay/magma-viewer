package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func load(t *testing.T, yaml string) (*Config, error) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	return Load(p)
}

const minimal = `
admin: {username: admin, password: secret}
`

func TestLoadDefaults(t *testing.T) {
	c, err := load(t, minimal)
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != ":8080" || c.Schedule != "* * * * *" || c.Admin.SessionTTL != 7*24*time.Hour ||
		c.Magma.Timeout != 30*time.Second || c.Storage.Dir != "/data/images" || c.Storage.TempDir != "/tmp" {
		t.Fatalf("defaults: %+v", c)
	}
	if c.TrustedProxyPrefixes() != nil {
		t.Fatal("unset trusted_proxies should mean the built-in default")
	}
}

func TestLoadLegacyMagmaFields(t *testing.T) {
	c, err := load(t, minimal+`magma: {url: "https://example.com/board", cookie: "legacy-cookie"}`)
	if err != nil {
		t.Fatal(err)
	}
	if c.Magma.URL != "https://example.com/board" || c.Magma.Cookie != "legacy-cookie" {
		t.Fatalf("legacy magma fields: %+v", c.Magma)
	}
}

func TestLegacyMagmaURLValidation(t *testing.T) {
	for name, yaml := range map[string]string{
		"empty": minimal + `magma: {url: ""}`,
		"http":  minimal + `magma: {url: "http://example.com/board"}`,
		"https": minimal + `magma: {url: "https://example.com/board"}`,
	} {
		if _, err := load(t, yaml); err != nil {
			t.Errorf("%s: rejected: %v", name, err)
		}
	}

	for name, yaml := range map[string]string{
		"relative": minimal + `magma: {url: "/board"}`,
		"no host":  minimal + `magma: {url: "https://"}`,
		"non-http": minimal + `magma: {url: "ftp://example.com/board"}`,
	} {
		if _, err := load(t, yaml); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestLoadRejects(t *testing.T) {
	cases := map[string]string{
		"placeholder password": `
admin: {username: admin, password: change-me}`,
		"bad listen":   minimal + `listen: "8080"`,
		"bad proxy":    minimal + `trusted_proxies: ["nope"]`,
		"bad schedule": minimal + `schedule: "every minute"`,
	}
	for name, yaml := range cases {
		if _, err := load(t, yaml); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestTrustedProxies(t *testing.T) {
	c, err := load(t, minimal+`trusted_proxies: ["127.0.0.1", "172.16.0.0/12", "::1"]`)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range c.TrustedProxyPrefixes() {
		got = append(got, p.String())
	}
	if strings.Join(got, " ") != "127.0.0.1/32 172.16.0.0/12 ::1/128" {
		t.Fatalf("parsed %v", got)
	}
	c, err = load(t, minimal+`trusted_proxies: []`)
	if err != nil {
		t.Fatal(err)
	}
	if p := c.TrustedProxyPrefixes(); p == nil || len(p) != 0 {
		t.Fatalf("explicit empty list should trust nobody, got %v", p)
	}
}

func TestUnknownKeyStillLoads(t *testing.T) {
	if _, err := load(t, minimal+"lisen: \":9000\"\n"); err != nil {
		t.Fatalf("unknown key should only warn: %v", err)
	}
}

func TestNotifyConfig(t *testing.T) {
	c, err := load(t, minimal)
	if err != nil {
		t.Fatal(err)
	}
	if c.Notify.Format != "json" {
		t.Fatalf("default format %q", c.Notify.Format)
	}
	c, err = load(t, minimal+`notify: {webhook: "https://ntfy.sh/x", format: text}`)
	if err != nil || c.Notify.Format != "text" || c.Notify.Webhook != "https://ntfy.sh/x" {
		t.Fatalf("text format: %v %+v", err, c.Notify)
	}
	for name, yaml := range map[string]string{
		"non-http webhook": minimal + `notify: {webhook: "ftp://x/y"}`,
		"webhook no host":  minimal + `notify: {webhook: "https://"}`,
		"bad format":       minimal + `notify: {webhook: "https://x/y", format: xml}`,
	} {
		if _, err := load(t, yaml); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSEOConfig(t *testing.T) {
	c, err := load(t, minimal+`seo: {base_url: "https://a.example/", noindex: true}`)
	if err != nil {
		t.Fatal(err)
	}
	if c.SEO.BaseURL != "https://a.example" || !c.SEO.NoIndex {
		t.Fatalf("seo config: %+v", c.SEO)
	}

	for name, tc := range map[string]struct {
		in, want string
	}{
		"http with port":   {"http://host.example:8080", "http://host.example:8080"},
		"ipv6 with port":   {"https://[::1]:8443/", "https://[::1]:8443"},
		"ipv4":             {"http://127.0.0.1/", "http://127.0.0.1"},
		"uppercase scheme": {"HTTPS://a.example", "https://a.example"},
	} {
		got, err := load(t, minimal+`seo: {base_url: "`+tc.in+`"}`)
		if err != nil {
			t.Errorf("%s: rejected: %v", name, err)
			continue
		}
		if got.SEO.BaseURL != tc.want {
			t.Errorf("%s: base_url = %q, want %q", name, got.SEO.BaseURL, tc.want)
		}
	}

	for name, yaml := range map[string]string{
		"non-http":           minimal + `seo: {base_url: "ftp://x"}`,
		"with path":          minimal + `seo: {base_url: "https://x/sub"}`,
		"with query":         minimal + `seo: {base_url: "https://x/?q=1"}`,
		"bare query":         minimal + `seo: {base_url: "https://x/?"}`,
		"with fragment":      minimal + `seo: {base_url: "https://x/#f"}`,
		"bare fragment":      minimal + `seo: {base_url: "https://x/#"}`,
		"with userinfo":      minimal + `seo: {base_url: "https://u@x"}`,
		"empty host":         minimal + `seo: {base_url: "https://"}`,
		"empty host port":    minimal + `seo: {base_url: "https://:8080"}`,
		"trailing colon":     minimal + `seo: {base_url: "https://x:"}`,
		"port zero":          minimal + `seo: {base_url: "https://x:0"}`,
		"port overflow":      minimal + `seo: {base_url: "https://x:99999"}`,
		"ipv6 zone":          minimal + `seo: {base_url: "https://[fe80::1%25en0]"}`,
		"opaque url":         minimal + `seo: {base_url: "https:example.com"}`,
		"invalid host chars": minimal + `seo: {base_url: 'https://a"b<c>'}`,
		"whitespace":         minimal + `seo: {base_url: " https://a.example "}`,
		"not a url":          minimal + `seo: {base_url: "notaurl"}`,
	} {
		if _, err := load(t, yaml); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
