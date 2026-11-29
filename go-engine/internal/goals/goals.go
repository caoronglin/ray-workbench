package goals

import (
	"fmt"
	"strings"
	"time"

	"github.com/caoronglin/obsidian-workbench-go/internal/assets"
)

// RenderYearGoal 从嵌入静态资源渲染年度目标笔记骨架。
func RenderYearGoal(year int, now time.Time) string {
	tpl, err := assets.ReadText("year_goal.md")
	if err != nil {
		tpl = "# {{year}} 年度目标\n\n## AI 拆解草案\n"
	}
	return strings.NewReplacer(
		"{{year}}", fmt.Sprintf("%d", year),
		"{{date}}", now.Format("2006-01-02"),
	).Replace(tpl)
}

// AppendBreakdownDraft 将 AI 拆解的月/周/日行动项追加到目标文档的「AI 拆解草案」小节。
func AppendBreakdownDraft(existing string, draftLines []string) string {
	var b strings.Builder
	b.WriteString(strings.TrimRight(existing, "\n"))
	if !strings.Contains(existing, "## AI 拆解草案") {
		b.WriteString("\n\n## AI 拆解草案")
	}
	b.WriteString("\n\n")
	for _, l := range draftLines {
		t := strings.TrimSpace(l)
		if t != "" {
			b.WriteString(t + "\n")
		}
	}
	return b.String()
}
