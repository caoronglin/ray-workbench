package goals

import (
	"strings"
	"testing"
	"time"
)

func TestGoals(t *testing.T) {
	txt := RenderYearGoal(2026, time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC))
	if !strings.Contains(txt, "2026 年度目标") {
		t.Fatalf("unexpected goal text: %s", txt)
	}
	next := AppendBreakdownDraft(txt, []string{"- [ ] Q1 完成 Go 重写"})
	if !strings.Contains(next, "Q1 完成 Go 重写") {
		t.Fatalf("draft not appended: %s", next)
	}
}
