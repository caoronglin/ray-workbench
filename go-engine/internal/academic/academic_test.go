package academic

import "testing"

func TestAcademicTools(t *testing.T) {
	issues := ValidateFormulas("$$\n\\begin{align}\nx=1\n")
	if len(issues) < 2 {
		t.Fatalf("expected unclosed math and env, got %+v", issues)
	}
	entries := ParseBibEntries("@article{zhang2026, title={Demo}}")
	missing := FindMissingCitations("See [@zhang2026] and \\cite{unknown2025}", entries)
	if len(missing) != 1 || missing[0] != "unknown2025" {
		t.Fatalf("unexpected missing citations: %+v", missing)
	}
	if got := LatexToTypst(`a \times b \leq c`); got != "a times b <= c" {
		t.Fatalf("unexpected typst: %s", got)
	}
}
