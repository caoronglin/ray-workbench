package linter

import (
	"strings"
	"testing"
)

func TestLintAndFormatMarkdown(t *testing.T) {
	src := "使用Obsidian2026和[链接](https://example.com/v1文档)与`codeA1`及$x1$\n## 标题二\n正文  \n"
	next, changed := FormatMarkdown(src)
	if !changed {
		t.Fatal("expected markdown to be formatted")
	}
	if !strings.Contains(next, "使用 Obsidian2026 和[链接](https://example.com/v1文档)") {
		t.Fatalf("URL or spacing broken: %s", next)
	}
	if !strings.Contains(next, "\n\n## 标题二\n") {
		t.Fatalf("expected blank line before heading: %s", next)
	}
}
