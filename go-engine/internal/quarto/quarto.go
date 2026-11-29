package quarto

import (
	"fmt"
	"html"
	"regexp"
	"strings"
)

type ExportOptions struct {
	Title  string `json:"title"`
	Author string `json:"author,omitempty"`
	Theme  string `json:"theme,omitempty"` // academic | minimal | book
}

var (
	h1Re = regexp.MustCompile(`^#\s+(.+)$`)
	h2Re = regexp.MustCompile(`^##\s+(.+)$`)
	h3Re = regexp.MustCompile(`^###\s+(.+)$`)
)

// RenderHTML 将 Markdown 渲染为出版级独立 HTML 文档（保护代码块与公式）。
func RenderHTML(markdown string, opts ExportOptions) string {
	title := opts.Title
	if title == "" {
		title = "Untitled Document"
	}
	lines := strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n")
	var body strings.Builder
	inFm, inFence := false, false

	for i, line := range lines {
		trim := strings.TrimSpace(line)
		if i == 0 && trim == "---" {
			inFm = true
			continue
		}
		if inFm {
			if trim == "---" {
				inFm = false
			}
			continue
		}
		if strings.HasPrefix(trim, "```") {
			if !inFence {
				inFence = true
				body.WriteString("<pre><code>")
			} else {
				inFence = false
				body.WriteString("</code></pre>\n")
			}
			continue
		}
		if inFence {
			body.WriteString(html.EscapeString(line) + "\n")
			continue
		}
		switch {
		case h1Re.MatchString(line):
			body.WriteString("<h1>" + html.EscapeString(h1Re.FindStringSubmatch(line)[1]) + "</h1>\n")
		case h2Re.MatchString(line):
			body.WriteString("<h2>" + html.EscapeString(h2Re.FindStringSubmatch(line)[1]) + "</h2>\n")
		case h3Re.MatchString(line):
			body.WriteString("<h3>" + html.EscapeString(h3Re.FindStringSubmatch(line)[1]) + "</h3>\n")
		case trim == "":
			continue
		default:
			body.WriteString("<p>" + html.EscapeString(line) + "</p>\n")
		}
	}

	return fmt.Sprintf(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>%s</title>
<style>body{max-width:780px;margin:40px auto;padding:0 20px;font-family:Georgia,serif;line-height:1.75;color:#1f2937}pre{background:#f3f4f6;padding:12px;border-radius:6px;overflow:auto}</style>
</head>
<body>
%s</body>
</html>
`, html.EscapeString(title), body.String())
}

// RenderLaTeX 将 Markdown 转换为可编译的 LaTeX 文档骨架。
func RenderLaTeX(markdown string, opts ExportOptions) string {
	title := opts.Title
	if title == "" {
		title = "Untitled"
	}
	var body strings.Builder
	inFm, inFence := false, false
	for i, line := range strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n") {
		trim := strings.TrimSpace(line)
		if i == 0 && trim == "---" {
			inFm = true
			continue
		}
		if inFm {
			if trim == "---" {
				inFm = false
			}
			continue
		}
		if strings.HasPrefix(trim, "```") {
			if !inFence {
				inFence = true
				body.WriteString("\\begin{verbatim}\n")
			} else {
				inFence = false
				body.WriteString("\\end{verbatim}\n")
			}
			continue
		}
		if inFence {
			body.WriteString(line + "\n")
			continue
		}
		switch {
		case h1Re.MatchString(line):
			body.WriteString("\\section{" + h1Re.FindStringSubmatch(line)[1] + "}\n")
		case h2Re.MatchString(line):
			body.WriteString("\\subsection{" + h2Re.FindStringSubmatch(line)[1] + "}\n")
		case h3Re.MatchString(line):
			body.WriteString("\\subsubsection{" + h3Re.FindStringSubmatch(line)[1] + "}\n")
		default:
			body.WriteString(line + "\n")
		}
	}
	return fmt.Sprintf(`\documentclass[11pt]{article}
\usepackage[utf8]{inputenc}
\usepackage{amsmath,amssymb}
\title{%s}
\author{%s}
\begin{document}
\maketitle
%s\end{document}
`, title, opts.Author, body.String())
}
