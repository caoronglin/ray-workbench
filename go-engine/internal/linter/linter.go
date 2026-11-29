package linter

import (
	"fmt"
	"regexp"
	"strings"
)

type Warning struct {
	Line    int    `json:"line"`
	Rule    string `json:"rule"`
	Message string `json:"message"`
}

var (
	protectRe  = regexp.MustCompile("(`[^`]+`|\\$\\$?[^$]+\\$\\$?|!?\\[[^\\]]*\\]\\([^)]+\\)|https?://[^\\s)]+)")
	cjkAsciiRe = regexp.MustCompile(`([\p{Han}])([A-Za-z0-9])`)
	asciiCjkRe = regexp.MustCompile(`([A-Za-z0-9])([\p{Han}])`)
	headingRe  = regexp.MustCompile(`^(#{1,6})\s+`)
)

func addCJKSpaceInLine(line string) string {
	var saved []string
	masked := protectRe.ReplaceAllStringFunc(line, func(m string) string {
		idx := len(saved)
		saved = append(saved, m)
		return fmt.Sprintf("\x00OWB%d\x00", idx)
	})
	spaced := cjkAsciiRe.ReplaceAllString(masked, "$1 $2")
	spaced = asciiCjkRe.ReplaceAllString(spaced, "$1 $2")
	for i, orig := range saved {
		spaced = strings.ReplaceAll(spaced, fmt.Sprintf("\x00OWB%d\x00", i), orig)
	}
	return spaced
}

// LintMarkdown 扫描标题跳级、未闭合代码块、多余行尾空白、3+连续空行与中英文漏空格。
func LintMarkdown(content string) []Warning {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	var warns []Warning
	inFm, inFence := false, false
	fenceStart, prevHeading, blankRun := -1, 0, 0

	for i, line := range lines {
		no := i + 1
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
				fenceStart = no
			} else {
				inFence = false
				fenceStart = -1
			}
			blankRun = 0
			continue
		}
		if inFence {
			continue
		}
		if trim == "" {
			blankRun++
			if blankRun == 3 {
				warns = append(warns, Warning{Line: no, Rule: "excess-blank-lines", Message: fmt.Sprintf("第 %d 行存在 3 行以上连续空行", no)})
			}
			continue
		}
		blankRun = 0
		if strings.HasSuffix(line, " ") || strings.HasSuffix(line, "\t") {
			if !(len(line) >= 3 && strings.HasSuffix(line, "  ") && line[len(line)-3] != ' ') {
				warns = append(warns, Warning{Line: no, Rule: "trailing-spaces", Message: fmt.Sprintf("第 %d 行包含多余行尾空白", no)})
			}
		}
		if m := headingRe.FindStringSubmatch(line); len(m) == 2 {
			lvl := len(m[1])
			if prevHeading > 0 && lvl > prevHeading+1 {
				warns = append(warns, Warning{Line: no, Rule: "heading-jump", Message: fmt.Sprintf("第 %d 行标题跳级（H%d -> H%d）", no, prevHeading, lvl)})
			}
			prevHeading = lvl
		}
		if addCJKSpaceInLine(line) != line {
			warns = append(warns, Warning{Line: no, Rule: "missing-cjk-space", Message: fmt.Sprintf("第 %d 行中英文/数字之间缺少空格", no)})
		}
	}
	if inFence && fenceStart > 0 {
		warns = append(warns, Warning{Line: fenceStart, Rule: "unclosed-fence", Message: fmt.Sprintf("第 %d 行代码块未闭合", fenceStart)})
	}
	return warns
}

// FormatMarkdown 执行保护 frontmatter/代码/公式/URL 的中英文留白、块空行与空白规范化。
func FormatMarkdown(content string) (string, bool) {
	raw := strings.ReplaceAll(content, "\r\n", "\n")
	lines := strings.Split(raw, "\n")
	out := make([]string, 0, len(lines)+8)
	inFm, inFence, inMath := false, false, false
	blankRun := 0

	for i, line := range lines {
		trim := strings.TrimSpace(line)
		if i == 0 && trim == "---" {
			inFm = true
			out = append(out, line)
			continue
		}
		if inFm {
			if trim == "---" {
				inFm = false
			}
			out = append(out, line)
			continue
		}
		if strings.HasPrefix(trim, "```") {
			if !inFence && len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" {
				out = append(out, "")
			}
			inFence = !inFence
			blankRun = 0
			out = append(out, line)
			continue
		}
		if inFence {
			out = append(out, line)
			continue
		}
		if trim == "$$" {
			inMath = !inMath
			blankRun = 0
			out = append(out, line)
			continue
		}
		if inMath {
			out = append(out, line)
			continue
		}
		if trim == "" {
			blankRun++
			if blankRun <= 2 {
				out = append(out, "")
			}
			continue
		}
		blankRun = 0
		if headingRe.MatchString(line) && len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" && strings.TrimSpace(out[len(out)-1]) != "---" {
			out = append(out, "")
		}
		cleaned := addCJKSpaceInLine(line)
		if !(len(cleaned) >= 3 && strings.HasSuffix(cleaned, "  ") && cleaned[len(cleaned)-3] != ' ') {
			cleaned = strings.TrimRight(cleaned, " \t")
		}
		out = append(out, cleaned)
	}
	next := strings.TrimRight(strings.Join(out, "\n"), "\n") + "\n"
	return next, next != content
}
