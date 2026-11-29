package doctor

import (
	"context"
	"testing"
)

func TestRunHealthCheck(t *testing.T) {
	rep := RunHealthCheck(context.Background(), []NoteInput{
		{Path: "empty.md", Content: "hi", Size: 2},
		{Path: "good.md", Content: "---\ntitle: ok\n---\nBody content long enough", Size: 100},
	})
	if rep.TotalChecked != 2 || len(rep.Issues) != 1 || rep.Issues[0].Kind != "empty-note" {
		t.Fatalf("unexpected doctor report: %+v", rep)
	}
}
