package privacy

import (
	"strings"
	"testing"
)

func TestToggleGitignoreRule(t *testing.T) {
	next, changed := ToggleGitignoreRule("node_modules/\n", "vault/隐私", true)
	if !changed || !strings.Contains(next, "vault/隐私/") {
		t.Fatalf("expected privacy rule added: %q", next)
	}
	restored, changed2 := ToggleGitignoreRule(next, "vault/隐私", false)
	if !changed2 || strings.Contains(restored, "vault/隐私/") {
		t.Fatalf("expected privacy rule removed: %q", restored)
	}
}
