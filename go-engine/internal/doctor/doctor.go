package doctor

import (
	"context"
	"strings"

	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
)

type NoteInput struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Size    int64  `json:"size"`
}

type Issue struct {
	Path    string `json:"path"`
	Kind    string `json:"kind"` // empty-note | missing-frontmatter | oversized
	Message string `json:"message"`
}

type Report struct {
	TotalChecked int     `json:"totalChecked"`
	Issues       []Issue `json:"issues"`
	HealthScore  int     `json:"healthScore"`
}

// RunHealthCheck 利用 ParallelMap 多核并发扫描 Vault 健康度（空笔记、缺 frontmatter、超大文本）。
func RunHealthCheck(ctx context.Context, notes []NoteInput) Report {
	perNote := runtimekit.ParallelMap(ctx, notes, 0, func(_ context.Context, n NoteInput) []Issue {
		var list []Issue
		trim := strings.TrimSpace(n.Content)
		if len(trim) < 10 {
			list = append(list, Issue{Path: n.Path, Kind: "empty-note", Message: "内容过短或为空笔记"})
		} else if !strings.HasPrefix(trim, "---") {
			list = append(list, Issue{Path: n.Path, Kind: "missing-frontmatter", Message: "缺少 YAML frontmatter"})
		}
		if n.Size > 512*1024 {
			list = append(list, Issue{Path: n.Path, Kind: "oversized", Message: "单篇笔记超过 512KB，建议拆分"})
		}
		return list
	})

	var all []Issue
	for _, list := range perNote {
		all = append(all, list...)
	}
	score := 100
	if len(notes) > 0 {
		penalty := (len(all) * 100) / (len(notes) * 2)
		if penalty > 100 {
			penalty = 100
		}
		score = 100 - penalty
	}
	return Report{TotalChecked: len(notes), Issues: all, HealthScore: score}
}
