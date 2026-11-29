package zotero

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	CloudAPIBase    = "https://api.zotero.org"
	LocalAPIBase    = "http://127.0.0.1:23119/api"
	MaxItemKeysReq  = 50
)

type Creator struct {
	CreatorType string `json:"creatorType,omitempty"`
	FirstName   string `json:"firstName,omitempty"`
	LastName    string `json:"lastName,omitempty"`
	Name        string `json:"name,omitempty"`
}

type Item struct {
	Key              string    `json:"key"`
	Version          int       `json:"version,omitempty"`
	ItemType         string    `json:"itemType,omitempty"`
	Title            string    `json:"title,omitempty"`
	Creators         []Creator `json:"creators,omitempty"`
	Date             string    `json:"date,omitempty"`
	AbstractNote     string    `json:"abstractNote,omitempty"`
	PublicationTitle string    `json:"publicationTitle,omitempty"`
	DOI              string    `json:"DOI,omitempty"`
	URL              string    `json:"url,omitempty"`
}

type SyncResult struct {
	Items               []Item `json:"items"`
	Total               int    `json:"total"`
	Source              string `json:"source"`
	LastModifiedVersion int    `json:"lastModifiedVersion,omitempty"`
	ServerID            string `json:"serverId,omitempty"`
	NotModified         bool   `json:"notModified,omitempty"`
}

type Client struct {
	APIKey      string
	UserID      string
	LibraryType string // "user" | "group"
	UseLocalAPI bool
	HTTPClient  *http.Client

	mu           sync.Mutex
	backoffUntil time.Time
}

var (
	yearRe = regexp.MustCompile(`(\d{4})`)
	slugRe = regexp.MustCompile(`[^a-z0-9\p{Han}]`)
)

func (c *Client) httpClient() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{Timeout: 20 * time.Second}
}

func (c *Client) prefix() string {
	t := "users"
	if c.LibraryType == "group" {
		t = "groups"
	}
	return fmt.Sprintf("/%s/%s", t, strings.TrimSpace(c.UserID))
}

func (c *Client) recordBackoff(h http.Header) {
	raw := h.Get("Backoff")
	if raw == "" {
		raw = h.Get("Retry-After")
	}
	if sec, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && sec > 0 {
		c.mu.Lock()
		until := time.Now().Add(time.Duration(sec) * time.Second)
		if until.After(c.backoffUntil) {
			c.backoffUntil = until
		}
		c.mu.Unlock()
	}
}

func (c *Client) doGet(ctx context.Context, base, path string, params url.Values, isLocal bool, extra map[string]string) (*http.Response, []byte, error) {
	if !isLocal {
		c.mu.Lock()
		wait := time.Until(c.backoffUntil)
		c.mu.Unlock()
		if wait > 0 && wait <= 15*time.Second {
			select {
			case <-time.After(wait):
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			}
		}
	}

	u := strings.TrimRight(base, "/") + path
	if len(params) > 0 {
		u += "?" + params.Encode()
	}

	for attempt := 0; attempt < 2; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, nil, err
		}
		req.Header.Set("Zotero-API-Version", "3")
		req.Header.Set("Accept", "application/json")
		if isLocal {
			req.Header.Set("Zotero-Allowed-Request", "1")
		} else if c.APIKey != "" {
			req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(c.APIKey))
		}
		for k, v := range extra {
			req.Header.Set(k, v)
		}

		resp, err := c.httpClient().Do(req)
		if err != nil {
			return nil, nil, err
		}
		body, readErr := io.ReadAll(resp.Body)
		resp.Body.Close()
		if !isLocal {
			c.recordBackoff(resp.Header)
		}
		if (resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable) && attempt == 0 {
			sec, _ := strconv.Atoi(strings.TrimSpace(resp.Header.Get("Retry-After")))
			if sec <= 0 || sec > 10 {
				sec = 2
			}
			select {
			case <-time.After(time.Duration(sec) * time.Second):
				continue
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			}
		}
		return resp, body, readErr
	}
	return nil, nil, fmt.Errorf("zotero rate limit retry exhausted")
}

// SyncModifiedItems 按 Zotero v3 规范使用 ?since= 与 If-Modified-Since-Version 增量拉取。
func (c *Client) SyncModifiedItems(ctx context.Context, sinceVersion int, limit int) (*SyncResult, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	params := url.Values{
		"format":   {"json"},
		"limit":    {strconv.Itoa(limit)},
		"itemType": {"-attachment ||note"},
	}
	extra := map[string]string{}
	if sinceVersion > 0 {
		params.Set("since", strconv.Itoa(sinceVersion))
		extra["If-Modified-Since-Version"] = strconv.Itoa(sinceVersion)
	}

	if c.APIKey != "" && c.UserID != "" {
		resp, body, err := c.doGet(ctx, CloudAPIBase, c.prefix()+"/items", params, false, extra)
		if err == nil && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusNotModified) {
			return parseSyncResult(resp, body, "cloud")
		}
	}
	if c.UseLocalAPI {
		resp, body, err := c.doGet(ctx, LocalAPIBase, "/users/0/items", params, true, extra)
		if err == nil && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusNotModified) {
			return parseSyncResult(resp, body, "local")
		}
		return nil, fmt.Errorf("zotero cloud & local API unreachable: %w", err)
	}
	return nil, fmt.Errorf("zotero client not configured")
}

func parseSyncResult(resp *http.Response, body []byte, source string) (*SyncResult, error) {
	ver, _ := strconv.Atoi(resp.Header.Get("Last-Modified-Version"))
	res := &SyncResult{
		Source:              source,
		LastModifiedVersion: ver,
		ServerID:            resp.Header.Get("Zotero-Server-ID"),
	}
	if resp.StatusCode == http.StatusNotModified {
		res.NotModified = true
		return res, nil
	}
	var raw []struct {
		Key     string `json:"key"`
		Version int    `json:"version"`
		Data    Item   `json:"data"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	items := make([]Item, 0, len(raw))
	for _, r := range raw {
		it := r.Data
		it.Key = r.Key
		it.Version = r.Version
		items = append(items, it)
	}
	total, _ := strconv.Atoi(resp.Header.Get("Total-Results"))
	if total == 0 {
		total = len(items)
	}
	res.Items = items
	res.Total = total
	return res, nil
}

// BuildCiteKey 生成稳定 citekey（如 zhang2026）。
func BuildCiteKey(it Item) string {
	rawName := ""
	if len(it.Creators) > 0 {
		cr := it.Creators[0]
		rawName = cr.LastName
		if rawName == "" {
			rawName = cr.Name
		}
		if rawName == "" {
			rawName = cr.FirstName
		}
	}
	slug := slugRe.ReplaceAllString(strings.ToLower(rawName), "")
	if len([]rune(slug)) > 16 {
		slug = string([]rune(slug)[:16])
	}
	year := ""
	if m := yearRe.FindStringSubmatch(it.Date); len(m) == 2 {
		year = m[1]
	}
	if slug != "" && year != "" {
		return slug + year
	}
	if slug != "" {
		return slug + "_" + it.Key
	}
	if it.Key != "" {
		return it.Key
	}
	return "unknown"
}

// FormatCitation 生成 5 种格式引用（author-year / pandoc / wikilink / footnote / latex）。
func FormatCitation(it Item, style string) string {
	ck := BuildCiteKey(it)
	switch style {
	case "pandoc":
		return fmt.Sprintf("[@%s]", ck)
	case "wikilink":
		return fmt.Sprintf("[[@%s]]", ck)
	case "footnote":
		return fmt.Sprintf("[^%s]", ck)
	case "latex":
		return fmt.Sprintf(`\cite{%s}`, ck)
	default:
		author := "佚名"
		if len(it.Creators) > 0 {
			cr := it.Creators[0]
			if cr.LastName != "" {
				author = cr.LastName
			} else if cr.Name != "" {
				author = cr.Name
			}
			if len(it.Creators) > 1 {
				author += " et al."
			}
		}
		if m := yearRe.FindStringSubmatch(it.Date); len(m) == 2 {
			return fmt.Sprintf("%s (%s)", author, m[1])
		}
		return author
	}
}
