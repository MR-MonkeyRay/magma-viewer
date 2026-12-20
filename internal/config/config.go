// Package config loads and validates the YAML configuration file.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/robfig/cron/v3"
	"go.yaml.in/yaml/v3"
)

type Config struct {
	Listen string `yaml:"listen"`
	// TrustedProxies lists the peers (IPs or CIDRs) whose X-Real-IP header is
	// believed; unset means loopback and private networks.
	TrustedProxies []string `yaml:"trusted_proxies"`
	Admin          Admin    `yaml:"admin"`
	Magma          Magma    `yaml:"magma"`
	Schedule       string   `yaml:"schedule"`
	Storage        Storage  `yaml:"storage"`
	Notify         Notify   `yaml:"notify"`
	SEO            SEO      `yaml:"seo"`

	proxies []netip.Prefix
}

// placeholderPassword is the sample config's value, which must not go live.
const placeholderPassword = "change-me"

type Admin struct {
	Username      string        `yaml:"username"`
	Password      string        `yaml:"password"`
	SessionSecret string        `yaml:"session_secret"`
	SessionTTL    time.Duration `yaml:"session_ttl"`
}

// Magma configures requests shared by all boards. URL and Cookie are legacy
// fields read only to migrate a pre-multi-board deployment on its first start.
type Magma struct {
	URL     string            `yaml:"url"`
	Cookie  string            `yaml:"cookie"`
	Headers map[string]string `yaml:"headers"`
	Timeout time.Duration     `yaml:"timeout"`
}

// Notify configures the optional alert webhook.
type Notify struct {
	Webhook string `yaml:"webhook"` // POST target; empty disables alerts
	Format  string `yaml:"format"`  // "json" (default) or "text"
}

// SEO configures search engine indexing and public URL generation.
type SEO struct {
	// BaseURL is the public origin (scheme and host) used for canonical links,
	// social cards, robots.txt, and sitemap.xml. Empty derives it from requests.
	BaseURL string `yaml:"base_url"`
	// NoIndex instructs search engines not to crawl or index the site.
	NoIndex bool `yaml:"noindex"`
}

type Storage struct {
	Dir     string `yaml:"dir"`
	TempDir string `yaml:"temp_dir"`
}

// Load reads the file at path, applies defaults and validates the result.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read config: %w", err)
	}
	c := &Config{}
	if err := yaml.Unmarshal(data, c); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	// A misspelt key would silently fall back to its default; warn rather than
	// refuse, so an upgrade never stops a running deployment over it.
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&Config{}); err != nil {
		log.Printf("config: WARNING %v", err)
	}
	c.applyDefaults()
	if err := c.validate(); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *Config) applyDefaults() {
	if c.Listen == "" {
		c.Listen = ":8080"
	}
	if c.Admin.SessionTTL <= 0 {
		c.Admin.SessionTTL = 7 * 24 * time.Hour
	}
	if c.Magma.Timeout <= 0 {
		c.Magma.Timeout = 30 * time.Second
	}
	if strings.TrimSpace(c.Schedule) == "" {
		c.Schedule = "* * * * *"
	}
	if c.Storage.Dir == "" {
		c.Storage.Dir = "/data/images"
	}
	if c.Storage.TempDir == "" {
		c.Storage.TempDir = "/tmp"
	}
	if c.Notify.Format == "" {
		c.Notify.Format = "json"
	}
}

func (c *Config) validate() error {
	var errs []error
	if c.Admin.Username == "" || c.Admin.Password == "" {
		errs = append(errs, errors.New("admin.username and admin.password are required"))
	} else if c.Admin.Password == placeholderPassword {
		errs = append(errs, fmt.Errorf("admin.password is still the sample value %q; set your own", placeholderPassword))
	}
	if _, _, err := net.SplitHostPort(c.Listen); err != nil {
		errs = append(errs, fmt.Errorf("invalid listen %q: %w", c.Listen, err))
	}
	if c.Magma.URL != "" {
		if u, err := url.Parse(c.Magma.URL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			errs = append(errs, errors.New("magma.url must be an http:// or https:// URL with a host"))
		}
	}
	if w := c.Notify.Webhook; w != "" {
		if u, err := url.Parse(w); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			errs = append(errs, errors.New("notify.webhook must be an http:// or https:// URL"))
		}
	}
	if c.Notify.Format != "json" && c.Notify.Format != "text" {
		errs = append(errs, fmt.Errorf("notify.format must be json or text, not %q", c.Notify.Format))
	}
	if b := c.SEO.BaseURL; b != "" {
		u, err := url.Parse(b)
		if err != nil || strings.TrimSpace(b) != b || (u.Scheme != "http" && u.Scheme != "https") ||
			u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
			strings.Contains(b, "#") || (u.Path != "" && u.Path != "/") || !validOriginHost(u.Host) {
			errs = append(errs, errors.New("seo.base_url must be an http:// or https:// origin such as https://viewer.example.com"))
		} else {
			c.SEO.BaseURL = u.Scheme + "://" + u.Host
		}
	}
	for _, p := range c.TrustedProxies {
		prefix, err := netip.ParsePrefix(p)
		if err != nil {
			addr, aerr := netip.ParseAddr(p)
			if aerr != nil {
				errs = append(errs, fmt.Errorf("invalid trusted_proxies entry %q", p))
				continue
			}
			prefix = netip.PrefixFrom(addr, addr.BitLen())
		}
		c.proxies = append(c.proxies, prefix.Masked())
	}
	if _, err := cron.ParseStandard(c.Schedule); err != nil {
		errs = append(errs, fmt.Errorf("invalid schedule %q: %w", c.Schedule, err))
	}
	return errors.Join(errs...)
}

// TrustedProxyPrefixes returns the parsed trusted_proxies, nil when unset.
// An explicit empty list trusts no proxy at all.
func (c *Config) TrustedProxyPrefixes() []netip.Prefix {
	if c.TrustedProxies == nil {
		return nil
	}
	return append([]netip.Prefix{}, c.proxies...)
}

func validOriginHost(host string) bool {
	if host == "" || strings.HasSuffix(host, ":") || strings.Contains(host, "%") {
		return false
	}
	var hostname, port string
	if strings.HasPrefix(host, "[") {
		if strings.HasSuffix(host, "]") {
			hostname = host[1 : len(host)-1]
		} else {
			var err error
			hostname, port, err = net.SplitHostPort(host)
			if err != nil || port == "" {
				return false
			}
		}
		addr, err := netip.ParseAddr(hostname)
		if err != nil || !addr.Is6() || addr.Zone() != "" {
			return false
		}
	} else {
		if strings.Contains(host, ":") {
			var err error
			hostname, port, err = net.SplitHostPort(host)
			if err != nil || port == "" {
				return false
			}
		} else {
			hostname = host
		}
		if hostname == "" {
			return false
		}
		if addr, err := netip.ParseAddr(hostname); err == nil {
			if !addr.Is4() || addr.Zone() != "" {
				return false
			}
		} else if !validDNSName(hostname) {
			return false
		}
	}
	if port != "" {
		for i := 0; i < len(port); i++ {
			if port[i] < '0' || port[i] > '9' {
				return false
			}
		}
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return false
		}
	}
	return true
}

func validDNSName(name string) bool {
	if len(name) == 0 || len(name) > 253 {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-') {
				return false
			}
		}
	}
	return true
}
