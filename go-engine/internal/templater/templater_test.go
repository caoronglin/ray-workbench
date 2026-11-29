package templater

import "testing"

func TestRenderSafeTemplates(t *testing.T) {
	out, err := Render("# <% tp.file.title %> (<% tp.date.now(\"YYYY-MM-DD\") %>)", Context{
		Title: "NoteA", NowUnix: 1795824000,
	})
	if err != nil || out == "" {
		t.Fatalf("unexpected render result: %q, err=%v", out, err)
	}
	if _, err := Render("<%* evil() %>", Context{}); err == nil {
		t.Fatal("expected execution block to be blocked")
	}
}
