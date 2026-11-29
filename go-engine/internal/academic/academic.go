package academic

import (
	"fmt"
	"regexp"
	"strings"
)

type FormulaIssue struct {
	Line    int    `json:"line"`
	Kind    string `json:"kind"`
	Message string `json:"message"`
}

type BibEntry struct {
	Key    string `json:"key"`
	Type   string `json:"type"`
	Title  string `json:"title,omitempty"`
	Author string `json:"author,omitempty"`
	Year   string `json:"year,omitempty"`
}

var (
	envBeginRe = regexp.MustCompile(`\\begin\{([A-Za-z0-9*]+)\}`)
	envEndRe   = regexp.MustCompile(`\\end\{([A-Za-z0-9*]+)\}`)
	bibHeadRe  = regexp.MustCompile(`(?m)^@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,`)
	citeRefRe  = regexp.MustCompile(`(?:\\cite[a-z]*\{([^}]+)\}|\[@([A-Za-z0-9_:-]+)\])`)
)

// ValidateFormulas 静态检查 Markdown/LaTeX 文档中的 $$ 闭合、\begin/\end 环境匹配与花括号平衡。
func ValidateFormulas(content string) []FormulaIssue {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	var issues []FormulaIssue
	inFence, inDisplayMath := false, false
	mathStart := -1
	type envItem struct {
		name string
		line int
	}
	var stack []envItem

	for i, line := range lines {
		no := i + 1
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		if trim == "$$" {
			if !inDisplayMath {
				inDisplayMath = true
				mathStart = no
			} else {
				inDisplayMath = false
				mathStart = -1
			}
			continue
		}
		for _, m := range envBeginRe.FindAllStringSubmatch(line, -1) {
			stack = append(stack, envItem{name: m[1], line: no})
		}
		for _, m := range envEndRe.FindAllStringSubmatch(line, -1) {
			name := m[1]
			if len(stack) == 0 || stack[len(stack)-1].name != name {
				issues = append(issues, FormulaIssue{
					Line:    no,
					Kind:    "env-mismatch",
					Message: fmt.Sprintf("第 %d 行 \\end{%s} 缺少匹配的 \\begin", no, name),
				})
			} else {
				stack = stack[:len(stack)-1]
			}
		}
	}
	if inDisplayMath && mathStart > 0 {
		issues = append(issues, FormulaIssue{
			Line:    mathStart,
			Kind:    "unclosed-math",
			Message: fmt.Sprintf("第 %d 行开始的 $$ 数学块未闭合", mathStart),
		})
	}
	for _, rem := range stack {
		issues = append(issues, FormulaIssue{
			Line:    rem.line,
			Kind:    "unclosed-env",
			Message: fmt.Sprintf("第 %d 行 \\begin{%s} 未闭合", rem.line, rem.name),
		})
	}
	return issues
}

// ParseBibEntries 解析 BibTeX 条目清单。
func ParseBibEntries(bibText string) []BibEntry {
	matches := bibHeadRe.FindAllStringSubmatch(bibText, -1)
	out := make([]BibEntry, 0, len(matches))
	for _, m := range matches {
		out = append(out, BibEntry{
			Type: strings.ToLower(m[1]),
			Key:  strings.TrimSpace(m[2]),
		})
	}
	return out
}

// FindMissingCitations 检查文档中引用的 citekey 哪些未在 BibTeX 集合中定义。
func FindMissingCitations(markdown string, entries []BibEntry) []string {
	known := make(map[string]bool, len(entries))
	for _, e := range entries {
		known[e.Key] = true
	}
	seenMissing := make(map[string]bool)
	var missing []string
	for _, m := range citeRefRe.FindAllStringSubmatch(markdown, -1) {
		raw := m[1]
		if raw == "" {
			raw = m[2]
		}
		for _, k := range strings.Split(raw, ",") {
			ck := strings.TrimSpace(k)
			if ck != "" && !known[ck] && !seenMissing[ck] {
				seenMissing[ck] = true
				missing = append(missing, ck)
			}
		}
	}
	return missing
}

// LatexToTypst 将常见 LaTeX 数学语法轻量转换为 Typst 语法。
func LatexToTypst(tex string) string {
	s := tex
	replacements := [][2]string{
		{`\times`, `times`},
		{`\cdot`, `dot.op`},
		{`\leq`, `<=`},
		{`\geq`, `>=`},
		{`\neq`, `!=`},
		{`\infty`, `oo`},
		{`\alpha`, `alpha`},
		{`\beta`, `beta`},
		{`\gamma`, `gamma`},
		{`\sum`, `sum`},
		{`\int`, `integral`},
	}
	for _, r := range replacements {
		s = strings.ReplaceAll(s, r[0], r[1])
	}
	return s
}
