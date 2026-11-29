package stats

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

type NoteStat struct {
	Path     string `json:"path"`
	Basename string `json:"basename"`
	CtimeMs  int64  `json:"ctimeMs"`
	MtimeMs  int64  `json:"mtimeMs"`
	Size     int64  `json:"size"`
}

type HeatCell struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
	Level int    `json:"level"`
}

type WeeklySummary struct {
	StartDate     string         `json:"startDate"`
	EndDate       string         `json:"endDate"`
	CreatedCount  int            `json:"createdCount"`
	ModifiedCount int            `json:"modifiedCount"`
	TopFolders    map[string]int `json:"topFolders"`
	Markdown      string         `json:"markdown"`
}

// BuildHeatmap 计算最近 weeks 周的写作热力日历（0-4 级热度）。
func BuildHeatmap(notes []NoteStat, weeks int, now time.Time) []HeatCell {
	if weeks <= 0 {
		weeks = 26
	}
	days := weeks * 7
	counts := make(map[string]int, days)
	for _, n := range notes {
		if n.MtimeMs <= 0 {
			continue
		}
		day := time.UnixMilli(n.MtimeMs).Format("2006-01-02")
		counts[day]++
	}
	cells := make([]HeatCell, 0, days)
	for i := days - 1; i >= 0; i-- {
		d := now.AddDate(0, 0, -i).Format("2006-01-02")
		c := counts[d]
		lvl := 0
		switch {
		case c >= 6:
			lvl = 4
		case c >= 4:
			lvl = 3
		case c >= 2:
			lvl = 2
		case c >= 1:
			lvl = 1
		}
		cells = append(cells, HeatCell{Date: d, Count: c, Level: lvl})
	}
	return cells
}

// BuildWeeklyReview 聚合近 7 日知识产出与活跃目录周报。
func BuildWeeklyReview(notes []NoteStat, pomoSessions, pomoMinutes int, now time.Time) WeeklySummary {
	start := now.AddDate(0, 0, -6)
	cutoff := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, now.Location()).UnixMilli()
	created := 0
	var modified []NoteStat
	folders := make(map[string]int)

	for _, n := range notes {
		if n.CtimeMs >= cutoff {
			created++
		}
		if n.MtimeMs >= cutoff {
			modified = append(modified, n)
			top := "根目录"
			if idx := strings.Index(n.Path, "/"); idx > 0 {
				top = n.Path[:idx]
			}
			folders[top]++
		}
	}
	sort.Slice(modified, func(i, j int) bool { return modified[i].MtimeMs > modified[j].MtimeMs })

	startStr := start.Format("2006-01-02")
	endStr := now.Format("2006-01-02")
	var b strings.Builder
	b.WriteString(fmt.Sprintf("# 知识与专注周报（%s ~ %s）\n\n", startStr, endStr))
	b.WriteString(fmt.Sprintf("- 新建笔记：**%d** 篇\n- 活跃修改：**%d** 篇\n- 番茄专注：**%d** 次（共 **%d** 分钟）\n\n## 近期重点笔记\n\n", created, len(modified), pomoSessions, pomoMinutes))
	limit := len(modified)
	if limit > 15 {
		limit = 15
	}
	for _, m := range modified[:limit] {
		b.WriteString(fmt.Sprintf("- [[%s]]（`%s`）\n", m.Basename, m.Path))
	}

	return WeeklySummary{
		StartDate:     startStr,
		EndDate:       endStr,
		CreatedCount:  created,
		ModifiedCount: len(modified),
		TopFolders:    folders,
		Markdown:      b.String(),
	}
}
