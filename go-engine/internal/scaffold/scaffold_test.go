package scaffold

import (
	"strings"
	"testing"
	"time"
)

func TestScaffold(t *testing.T) {
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	d := BuildDailyNote("vault/日记", 0, now)
	if d.Path != "vault/日记/2026-11-28.md" || !strings.Contains(d.Content, "2026-11-28") {
		t.Fatalf("unexpected daily note: %+v", d)
	}
	p := BuildProjectNote("vault/项目", "Alpha", now)
	if p.Path != "vault/项目/Alpha.md" || !strings.Contains(p.Content, "Alpha") {
		t.Fatalf("unexpected project note: %+v", p)
	}
}
