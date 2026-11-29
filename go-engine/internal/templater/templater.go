package templater

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Context struct {
	Title       string            `json:"title"`
	Path        string            `json:"path"`
	Folder      string            `json:"folder"`
	Frontmatter map[string]string `json:"frontmatter,omitempty"`
	NowUnix     int64             `json:"nowUnix,omitempty"`
}

var (
	tagRe      = regexp.MustCompile(`<%(\*?)\s*([\s\S]*?)\s*%>`)
	dateCallRe = regexp.MustCompile(`^tp\.date\.(now|yesterday|tomorrow)\(\s*(?:["']([^"']*)["'])?\s*(?:,\s*(-?\d+))?\s*\)$`)
)

func formatGoDate(t time.Time, fmtStr string) string {
	if fmtStr == "" {
		fmtStr = "YYYY-MM-DD"
	}
	r := strings.NewReplacer(
		"YYYY", fmt.Sprintf("%04d", t.Year()),
		"MM", fmt.Sprintf("%02d", int(t.Month())),
		"DD", fmt.Sprintf("%02d", t.Day()),
		"HH", fmt.Sprintf("%02d", t.Hour()),
		"mm", fmt.Sprintf("%02d", t.Minute()),
		"ss", fmt.Sprintf("%02d", t.Second()),
	)
	return r.Replace(fmtStr)
}

// Render 安全渲染白名单内的 <% tp.* %> 动态模板标签（零任意代码执行风险）。
func Render(templateText string, ctx Context) (string, error) {
	now := time.Now()
	if ctx.NowUnix > 0 {
		now = time.Unix(ctx.NowUnix, 0)
	}
	var renderErr error
	out := tagRe.ReplaceAllStringFunc(templateText, func(raw string) string {
		if renderErr != nil {
			return raw
		}
		m := tagRe.FindStringSubmatch(raw)
		if m[1] == "*" {
			renderErr = fmt.Errorf("安全拦截：Go 模板沙箱仅允许只读 tp.* 表达式，已拒绝 <%%* %%> 执行块")
			return ""
		}
		expr := strings.TrimSpace(m[2])
		if dm := dateCallRe.FindStringSubmatch(expr); len(dm) == 4 {
			fn, fmtStr, offStr := dm[1], dm[2], dm[3]
			offset := 0
			if fn == "yesterday" {
				offset = -1
			} else if fn == "tomorrow" {
				offset = 1
			} else if offStr != "" {
				offset, _ = strconv.Atoi(offStr)
			}
			return formatGoDate(now.AddDate(0, 0, offset), fmtStr)
		}
		switch expr {
		case "tp.file.title":
			return ctx.Title
		case "tp.file.path()", "tp.file.path(true)", "tp.file.path(false)":
			return ctx.Path
		case "tp.file.folder()", "tp.file.folder(true)", "tp.file.folder(false)":
			return ctx.Folder
		}
		if strings.HasPrefix(expr, "tp.frontmatter.") {
			key := strings.TrimPrefix(expr, "tp.frontmatter.")
			return ctx.Frontmatter[key]
		}
		renderErr = fmt.Errorf("安全拦截：不支持的模板表达式 %q", expr)
		return ""
	})
	return out, renderErr
}
