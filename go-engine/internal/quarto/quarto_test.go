package quarto

import (
	"strings"
	"testing"
)

func TestQuartoRender(t *testing.T) {
	html := RenderHTML("# Hello\nBody text", ExportOptions{Title: "Demo"})
	if !strings.Contains(html, "<h1>Hello</h1>") {
		t.Fatalf("unexpected html: %s", html)
	}
	tex := RenderLaTeX("# Intro\nBody", ExportOptions{Title: "Paper", Author: "Ada"})
	if !strings.Contains(tex, `\section{Intro}`) {
		t.Fatalf("unexpected tex: %s", tex)
	}
}
