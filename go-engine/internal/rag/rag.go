package rag

import (
	"math"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// Chunk 表示单篇笔记切分后的文本块。
type Chunk struct {
	Path    string    `json:"path"`
	Heading string    `json:"heading"`
	Text    string    `json:"text"`
	Vec     []float64 `json:"vec,omitempty"`
}

// ParsedQuery 表示 Omnisearch 风格解析后的结构化查询。
type ParsedQuery struct {
	Phrases    []string `json:"phrases"`
	Excludes   []string `json:"excludes"`
	Exts       []string `json:"exts"`
	Paths      []string `json:"paths"`
	Terms      []string `json:"terms"`
	CleanQuery string   `json:"cleanQuery"`
}

// SearchHit 表示检索命中结果。
type SearchHit struct {
	Chunk Chunk   `json:"chunk"`
	Index int     `json:"index"`
	Score float64 `json:"score"`
}

type posting struct {
	Idx int
	Wtf float64
}

// InvertedIndex 为内存倒排索引（O(posting_len) 检索）。
type InvertedIndex struct {
	N        int
	AvgLen   float64
	BodyLens []float64
	Postings map[string][]posting
	Chunks   []Chunk
}

var (
	phraseRe = regexp.MustCompile(`"([^"]+)"`)
	extRe    = regexp.MustCompile(`(?i)^ext:([a-z0-9]+)$`)
	dotExtRe = regexp.MustCompile(`(?i)^\.[a-z0-9]{1,8}$`)
)

// TokenizeForBM25 对中英文混合文本分词：英文/数字按词，中文按单字 + 双字 bigram。
func TokenizeForBM25(text string) []string {
	s := strings.ToLower(text)
	var tokens []string
	var asciiBuf strings.Builder
	var cjkRunes []rune

	flushASCII := func() {
		if asciiBuf.Len() > 0 {
			tokens = append(tokens, asciiBuf.String())
			asciiBuf.Reset()
		}
	}
	flushCJK := func() {
		for i := 0; i < len(cjkRunes); i++ {
			tokens = append(tokens, string(cjkRunes[i]))
			if i+1 < len(cjkRunes) {
				tokens = append(tokens, string([]rune{cjkRunes[i], cjkRunes[i+1]}))
			}
		}
		cjkRunes = cjkRunes[:0]
	}

	for _, r := range s {
		if r >= 0x4e00 && r <= 0x9fa5 {
			flushASCII()
			cjkRunes = append(cjkRunes, r)
		} else if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '@' || r == '.' || r == '-' {
			flushCJK()
			asciiBuf.WriteRune(r)
		} else {
			flushASCII()
			flushCJK()
		}
	}
	flushASCII()
	flushCJK()
	return tokens
}

// ParseSearchQuery 解析 Omnisearch 风格语法："phrase" / -exclude / .ext / path:dir。
func ParseSearchQuery(raw string) ParsedQuery {
	pq := ParsedQuery{}
	rest := phraseRe.ReplaceAllStringFunc(strings.TrimSpace(raw), func(m string) string {
		sub := phraseRe.FindStringSubmatch(m)
		if len(sub) > 1 {
			clean := strings.ToLower(strings.TrimSpace(sub[1]))
			if clean != "" {
				pq.Phrases = append(pq.Phrases, clean)
			}
		}
		return " "
	})

	for _, part := range strings.Fields(rest) {
		switch {
		case strings.HasPrefix(part, "-") && len(part) > 1:
			pq.Excludes = append(pq.Excludes, strings.ToLower(part[1:]))
		case extRe.MatchString(part):
			sub := extRe.FindStringSubmatch(part)
			pq.Exts = append(pq.Exts, "."+strings.ToLower(sub[1]))
		case dotExtRe.MatchString(part):
			pq.Exts = append(pq.Exts, strings.ToLower(part))
		case strings.HasPrefix(strings.ToLower(part), "path:") && len(part) > 5:
			pq.Paths = append(pq.Paths, strings.ToLower(part[5:]))
		default:
			pq.Terms = append(pq.Terms, part)
		}
	}

	cleanParts := append(append([]string{}, pq.Phrases...), pq.Terms...)
	pq.CleanQuery = strings.TrimSpace(strings.Join(cleanParts, " "))
	return pq
}

// BuildInvertedIndex 构建分层加权倒排索引（文件名 3.0x + 标题 2.0x + 正文 1.0x）。
func BuildInvertedIndex(chunks []Chunk) *InvertedIndex {
	n := len(chunks)
	postings := make(map[string][]posting, n*8)
	bodyLens := make([]float64, n)
	totalLen := 0.0

	for i, c := range chunks {
		base := strings.TrimSuffix(filepath.Base(c.Path), filepath.Ext(c.Path))
		bt := TokenizeForBM25(c.Text)
		ht := TokenizeForBM25(c.Heading)
		pt := TokenizeForBM25(base)

		bl := float64(len(bt))
		if bl < 1 {
			bl = 1
		}
		bodyLens[i] = bl
		totalLen += float64(len(bt))

		weighted := make(map[string]float64, len(bt)+len(ht)+len(pt))
		for _, t := range bt {
			weighted[t] += 1.0
		}
		for _, t := range ht {
			weighted[t] += 2.0
		}
		for _, t := range pt {
			weighted[t] += 3.0
		}
		for term, wtf := range weighted {
			postings[term] = append(postings[term], posting{Idx: i, Wtf: wtf})
		}
	}

	avg := 1.0
	if n > 0 && totalLen > 0 {
		avg = totalLen / float64(n)
	}
	return &InvertedIndex{
		N:        n,
		AvgLen:   avg,
		BodyLens: bodyLens,
		Postings: postings,
		Chunks:   chunks,
	}
}

// Search 执行 O(posting_len) 加权 BM25 检索。
func (idx *InvertedIndex) Search(query string, topK int) []SearchHit {
	if idx == nil || idx.N == 0 {
		return nil
	}
	if topK <= 0 {
		topK = 20
	}
	parsed := ParseSearchQuery(query)
	eff := parsed.CleanQuery
	if eff == "" {
		eff = strings.TrimSpace(query)
	}
	qTokens := TokenizeForBM25(eff)
	if len(qTokens) == 0 && len(parsed.Phrases) == 0 {
		return nil
	}

	const k1 = 1.5
	const b = 0.75
	scores := make(map[int]float64, 64)
	for _, qt := range qTokens {
		list := idx.Postings[qt]
		if len(list) == 0 {
			continue
		}
		nq := float64(len(list))
		idf := math.Log(1.0 + (float64(idx.N)-nq+0.5)/(nq+0.5))
		for _, p := range list {
			denom := p.Wtf + k1*(1.0-b+(b*idx.BodyLens[p.Idx])/idx.AvgLen)
			scores[p.Idx] += idf * ((p.Wtf * (k1 + 1.0)) / denom)
		}
	}

	hits := make([]SearchHit, 0, len(scores))
	for docIdx, baseScore := range scores {
		c := idx.Chunks[docIdx]
		pLower := strings.ToLower(c.Path)
		if len(parsed.Exts) > 0 && !hasAnySuffix(pLower, parsed.Exts) {
			continue
		}
		if len(parsed.Paths) > 0 && !hasAnySubstr(pLower, parsed.Paths) {
			continue
		}
		score := baseScore
		if len(parsed.Excludes) > 0 || len(parsed.Phrases) > 0 {
			full := strings.ToLower(c.Path + "\n" + c.Heading + "\n" + c.Text)
			if len(parsed.Excludes) > 0 && hasAnySubstr(full, parsed.Excludes) {
				continue
			}
			miss := false
			for _, ph := range parsed.Phrases {
				if strings.Contains(full, ph) {
					score += 3.0
				} else {
					miss = true
					break
				}
			}
			if miss {
				continue
			}
		}
		if score > 0 {
			hits = append(hits, SearchHit{Chunk: c, Index: docIdx, Score: score})
		}
	}

	sort.Slice(hits, func(i, j int) bool { return hits[i].Score > hits[j].Score })
	if len(hits) > topK {
		hits = hits[:topK]
	}
	return hits
}

// ReciprocalRankFusion 执行 RRF 倒数排名融合。
func ReciprocalRankFusion(lists [][]SearchHit, k float64) []SearchHit {
	if k <= 0 {
		k = 60
	}
	scores := make(map[string]float64)
	byKey := make(map[string]Chunk)
	for _, list := range lists {
		for rank, item := range list {
			prefix := item.Chunk.Text
			if len(prefix) > 60 {
				prefix = prefix[:60]
			}
			key := item.Chunk.Path + "::" + item.Chunk.Heading + "::" + prefix
			byKey[key] = item.Chunk
			scores[key] += 1.0 / (k + float64(rank+1))
		}
	}
	out := make([]SearchHit, 0, len(scores))
	for key, sc := range scores {
		out = append(out, SearchHit{Chunk: byKey[key], Score: sc})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	return out
}

func hasAnySuffix(s string, list []string) bool {
	for _, x := range list {
		if strings.HasSuffix(s, x) {
			return true
		}
	}
	return false
}

func hasAnySubstr(s string, list []string) bool {
	for _, x := range list {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}
