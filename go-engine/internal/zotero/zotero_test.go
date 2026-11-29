package zotero

import "testing"

func TestCitationFormats(t *testing.T) {
	it := Item{Key: "XYZ1", Creators: []Creator{{LastName: "Zhang"}}, Date: "2026-05"}
	if got := BuildCiteKey(it); got != "zhang2026" {
		t.Fatalf("expected zhang2026, got %s", got)
	}
	if got := FormatCitation(it, "pandoc"); got != "[@zhang2026]" {
		t.Fatalf("unexpected pandoc: %s", got)
	}
	if got := FormatCitation(it, "wikilink"); got != "[[@zhang2026]]" {
		t.Fatalf("unexpected wikilink: %s", got)
	}
	if got := FormatCitation(it, "latex"); got != `\cite{zhang2026}` {
		t.Fatalf("unexpected latex: %s", got)
	}
}
