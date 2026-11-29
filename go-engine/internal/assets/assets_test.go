package assets

import (
	"strings"
	"testing"
)

func TestEmbeddedStaticAssets(t *testing.T) {
	names, err := ListNames()
	if err != nil || len(names) < 4 {
		t.Fatalf("expected >= 4 embedded assets, got %v, err=%v", names, err)
	}
	daily, err := ReadText("daily.md")
	if err != nil || !strings.Contains(daily, "{{date}}") {
		t.Fatalf("unexpected daily.md: %q, err=%v", daily, err)
	}
}
