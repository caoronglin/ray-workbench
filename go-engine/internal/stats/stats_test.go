package stats

import (
	"testing"
	"time"
)

func TestHeatmapAndWeeklyReview(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	notes := []NoteStat{{Path: "notes/a.md", Basename: "a", CtimeMs: now.UnixMilli(), MtimeMs: now.UnixMilli()}}
	cells := BuildHeatmap(notes, 4, now)
	if len(cells) != 28 {
		t.Fatalf("expected 28 cells, got %d", len(cells))
	}
	wr := BuildWeeklyReview(notes, 4, 100, now)
	if wr.ModifiedCount != 1 || wr.CreatedCount != 1 {
		t.Fatalf("unexpected weekly review: %+v", wr)
	}
}
