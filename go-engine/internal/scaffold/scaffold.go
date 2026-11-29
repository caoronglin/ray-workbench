package scaffold

import (
	"path/filepath"
	"strings"
	"time"

	"github.com/caoronglin/obsidian-workbench-go/internal/assets"
)

type NotePlan struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// BuildDailyNote 生成指定偏移天数（0=今日，-1=昨日）的日记路径与嵌入模板内容。
func BuildDailyNote(dailyFolder string, offsetDays int, now time.Time) NotePlan {
	target := now.AddDate(0, 0, offsetDays)
	dateStr := target.Format("2006-01-02")
	dir := strings.Trim(filepath.ToSlash(dailyFolder), "/")
	if dir == "" {
		dir = "vault/日记"
	}
	tpl, err := assets.ReadText("daily.md")
	if err != nil {
		tpl = "# {{date}} 日记\n"
	}
	return NotePlan{
		Path:    dir + "/" + dateStr + ".md",
		Content: strings.ReplaceAll(tpl, "{{date}}", dateStr),
	}
}

// BuildProjectNote 生成新项目笔记路径与嵌入模板内容。
func BuildProjectNote(projectFolder, title string, now time.Time) NotePlan {
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = "未命名项目"
	}
	dir := strings.Trim(filepath.ToSlash(projectFolder), "/")
	if dir == "" {
		dir = "vault/项目"
	}
	tpl, err := assets.ReadText("project.md")
	if err != nil {
		tpl = "# {{title}}\n"
	}
	return NotePlan{
		Path: dir + "/" + cleanTitle + ".md",
		Content: strings.NewReplacer(
			"{{title}}", cleanTitle,
			"{{date}}", now.Format("2006-01-02"),
		).Replace(tpl),
	}
}
