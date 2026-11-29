package graph

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
)

type Edge struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type GraphReport struct {
	NodeCount int      `json:"nodeCount"`
	EdgeCount int      `json:"edgeCount"`
	Orphans   []string `json:"orphans"`
	Mermaid   string   `json:"mermaid"`
}

var wikiLinkRe = regexp.MustCompile(`\[\[([^\]|#]+)`)

func safeID(name string) string {
	var b strings.Builder
	b.WriteString("N_")
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else {
			b.WriteString(fmt.Sprintf("%x", r))
		}
	}
	return b.String()
}

// BuildKnowledgeGraph 解析全库双链、统计孤立节点并生成转义安全的 Mermaid 图谱。
func BuildKnowledgeGraph(notes map[string]string, maxEdges int) GraphReport {
	if maxEdges <= 0 {
		maxEdges = 120
	}
	deg := make(map[string]int, len(notes))
	for name := range notes {
		deg[name] = 0
	}

	var edges []Edge
	seen := make(map[string]bool)
	for from, body := range notes {
		for _, m := range wikiLinkRe.FindAllStringSubmatch(body, -1) {
			to := strings.TrimSpace(m[1])
			if to == "" || to == from {
				continue
			}
			key := from + "->" + to
			if seen[key] {
				continue
			}
			seen[key] = true
			edges = append(edges, Edge{From: from, To: to})
			deg[from]++
			deg[to]++
		}
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].From != edges[j].From {
			return edges[i].From < edges[j].From
		}
		return edges[i].To < edges[j].To
	})

	var orphans []string
	for name, d := range deg {
		if d == 0 {
			orphans = append(orphans, name)
		}
	}
	sort.Strings(orphans)

	buf := runtimekit.GetByteBuf()
	defer runtimekit.PutByteBuf(buf)
	buf.WriteString("```mermaid\ngraph TD\n")
	limit := len(edges)
	if limit > maxEdges {
		limit = maxEdges
	}
	for _, e := range edges[:limit] {
		fLabel := strings.ReplaceAll(e.From, `"`, `'`)
		tLabel := strings.ReplaceAll(e.To, `"`, `'`)
		buf.WriteString(fmt.Sprintf("  %s[\"%s\"] --> %s[\"%s\"]\n", safeID(e.From), fLabel, safeID(e.To), tLabel))
	}
	buf.WriteString("```\n")

	return GraphReport{
		NodeCount: len(notes),
		EdgeCount: len(edges),
		Orphans:   orphans,
		Mermaid:   buf.String(),
	}
}
