package dataview

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type Column struct {
	Expr  string `json:"expr"`
	Alias string `json:"alias"`
}

type WhereClause struct {
	Field string `json:"field"`
	Op    string `json:"op"`
	Value string `json:"value"`
}

type SortClause struct {
	Field string `json:"field"`
	Desc  bool   `json:"desc"`
}

type Query struct {
	Type       string        `json:"type"` // TABLE | LIST | TASK
	Columns    []Column      `json:"columns"`
	FromFolder string        `json:"fromFolder,omitempty"`
	FromTag    string        `json:"fromTag,omitempty"`
	Wheres     []WhereClause `json:"wheres,omitempty"`
	Sort       *SortClause   `json:"sort,omitempty"`
	GroupBy    string        `json:"groupBy,omitempty"`
	Limit      int           `json:"limit,omitempty"`
}

type FileMeta struct {
	Name   string   `json:"name"`
	Path   string   `json:"path"`
	Folder string   `json:"folder"`
	Size   int64    `json:"size"`
	Mtime  int64    `json:"mtime"`
	Tags   []string `json:"tags"`
}

type NoteRecord struct {
	File   FileMeta          `json:"file"`
	Fields map[string]string `json:"fields"`
}

var (
	inlineBracketRe = regexp.MustCompile(`[\[\(]([A-Za-z0-9_\-\p{Han} ]+?)::\s*([^\]\)]+?)[\]\)]`)
	wholeLineRe     = regexp.MustCompile(`^([A-Za-z0-9_\-\p{Han}* ]+?)::\s*(.+)$`)
	whereRe         = regexp.MustCompile(`(?i)^([A-Za-z0-9_.\-\p{Han}]+)\s*(>=|<=|!=|=|>|<|contains)\s*(.+)$`)
	asColRe         = regexp.MustCompile(`(?i)^(.+?)\s+AS\s+["']?(.+?)["']?$`)
	unsafeKeys      = map[string]bool{"__proto__": true, "constructor": true, "prototype": true}
)

// ParseInlineFields 提取 Markdown 正文中的 Key:: Value / [k:: v] / (k:: v) 行内字段。
func ParseInlineFields(content string) map[string]string {
	fields := make(map[string]string)
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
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
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}

		for _, m := range inlineBracketRe.FindAllStringSubmatch(line, -1) {
			k := strings.TrimSpace(m[1])
			if k != "" && !unsafeKeys[k] {
				fields[k] = strings.TrimSpace(m[2])
			}
		}
		if !strings.ContainsAny(trim, "[]()") {
			if m := wholeLineRe.FindStringSubmatch(trim); len(m) == 3 {
				k := strings.TrimSpace(strings.ReplaceAll(m[1], "*", ""))
				if k != "" && !unsafeKeys[k] {
					fields[k] = strings.TrimSpace(m[2])
				}
			}
		}
	}
	return fields
}

// ParseQuery 解析 DQL 查询语句。
func ParseQuery(source string) Query {
	q := Query{Type: "LIST"}
	for _, rawLine := range strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "//") {
			continue
		}
		up := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(up, "TABLE"):
			q.Type = "TABLE"
			rest := strings.TrimSpace(line[5:])
			if strings.HasPrefix(strings.ToUpper(rest), "WITHOUT ID ") {
				rest = strings.TrimSpace(rest[11:])
			}
			if rest != "" {
				for _, part := range strings.Split(rest, ",") {
					p := strings.TrimSpace(part)
					if m := asColRe.FindStringSubmatch(p); len(m) == 3 {
						q.Columns = append(q.Columns, Column{Expr: strings.TrimSpace(m[1]), Alias: strings.TrimSpace(m[2])})
					} else if p != "" {
						q.Columns = append(q.Columns, Column{Expr: p, Alias: p})
					}
				}
			}
		case strings.HasPrefix(up, "LIST"):
			q.Type = "LIST"
			if rest := strings.TrimSpace(line[4:]); rest != "" {
				q.Columns = []Column{{Expr: rest, Alias: rest}}
			}
		case strings.HasPrefix(up, "TASK"):
			q.Type = "TASK"
		case strings.HasPrefix(up, "FROM"):
			rest := strings.TrimSpace(line[4:])
			if strings.HasPrefix(rest, "#") {
				q.FromTag = strings.TrimPrefix(rest, "#")
			} else {
				q.FromFolder = strings.Trim(strings.Trim(rest, `"'`), "/")
			}
		case strings.HasPrefix(up, "WHERE"):
			rest := strings.TrimSpace(line[5:])
			if m := whereRe.FindStringSubmatch(rest); len(m) == 4 {
				q.Wheres = append(q.Wheres, WhereClause{
					Field: strings.TrimSpace(m[1]),
					Op:    strings.ToLower(m[2]),
					Value: strings.Trim(strings.TrimSpace(m[3]), `"'`),
				})
			}
		case strings.HasPrefix(up, "SORT"):
			parts := strings.Fields(strings.TrimSpace(line[4:]))
			if len(parts) > 0 {
				q.Sort = &SortClause{
					Field: parts[0],
					Desc:  len(parts) > 1 && strings.ToUpper(parts[1]) == "DESC",
				}
			}
		case strings.HasPrefix(up, "GROUP BY"):
			q.GroupBy = strings.TrimSpace(line[8:])
		case strings.HasPrefix(up, "LIMIT"):
			if n, err := strconv.Atoi(strings.TrimSpace(line[5:])); err == nil && n > 0 {
				q.Limit = n
			}
		}
	}
	return q
}

func ResolveField(r NoteRecord, expr string) string {
	if unsafeKeys[expr] {
		return ""
	}
	switch expr {
	case "file.name":
		return r.File.Name
	case "file.path":
		return r.File.Path
	case "file.folder":
		return r.File.Folder
	case "file.size":
		return strconv.FormatInt(r.File.Size, 10)
	case "file.mtime":
		return strconv.FormatInt(r.File.Mtime, 10)
	case "file.tags":
		return strings.Join(r.File.Tags, ", ")
	default:
		return r.Fields[expr]
	}
}

// Execute 执行 DQL 过滤、排序与条数截断。
func Execute(q Query, records []NoteRecord) []NoteRecord {
	out := make([]NoteRecord, 0, len(records))
	for _, r := range records {
		if q.FromFolder != "" && r.File.Folder != q.FromFolder && !strings.HasPrefix(r.File.Path, q.FromFolder+"/") {
			continue
		}
		if q.FromTag != "" {
			want := strings.ToLower(q.FromTag)
			found := false
			for _, t := range r.File.Tags {
				clean := strings.ToLower(strings.TrimPrefix(t, "#"))
				if clean == want || strings.HasPrefix(clean, want+"/") {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		ok := true
		for _, w := range q.Wheres {
			if !matchWhere(r, w) {
				ok = false
				break
			}
		}
		if ok {
			out = append(out, r)
		}
	}

	if q.Sort != nil {
		f, desc := q.Sort.Field, q.Sort.Desc
		sort.Slice(out, func(i, j int) bool {
			va, vb := ResolveField(out[i], f), ResolveField(out[j], f)
			na, ea := strconv.ParseFloat(va, 64)
			nb, eb := strconv.ParseFloat(vb, 64)
			var cmp int
			if ea == nil && eb == nil {
				if na < nb {
					cmp = -1
				} else if na > nb {
					cmp = 1
				}
			} else {
				cmp = strings.Compare(va, vb)
			}
			if desc {
				return cmp > 0
			}
			return cmp < 0
		})
	}
	if q.Limit > 0 && len(out) > q.Limit {
		out = out[:q.Limit]
	}
	return out
}

// ToMarkdownTable 将查询结果导出为静态 Markdown 表格。
func ToMarkdownTable(cols []Column, records []NoteRecord) string {
	allCols := append([]Column{{Expr: "file.name", Alias: "文件"}}, cols...)
	var b strings.Builder
	b.WriteString("|")
	for _, c := range allCols {
		b.WriteString(" " + escapePipe(c.Alias) + " |")
	}
	b.WriteString("\n|")
	for range allCols {
		b.WriteString(" --- |")
	}
	for _, rec := range records {
		b.WriteString("\n|")
		for idx, c := range allCols {
			if idx == 0 {
				b.WriteString(fmt.Sprintf(" [[%s]] |", escapePipe(rec.File.Name)))
			} else {
				b.WriteString(" " + escapePipe(ResolveField(rec, c.Expr)) + " |")
			}
		}
	}
	b.WriteString("\n")
	return b.String()
}

func matchWhere(r NoteRecord, w WhereClause) bool {
	lhs := strings.TrimSpace(ResolveField(r, w.Field))
	rhs := w.Value
	if w.Op == "contains" {
		return strings.Contains(strings.ToLower(lhs), strings.ToLower(rhs))
	}
	ln, le := strconv.ParseFloat(lhs, 64)
	rn, re := strconv.ParseFloat(rhs, 64)
	bothNum := le == nil && re == nil
	switch w.Op {
	case "=":
		if bothNum {
			return ln == rn
		}
		return strings.EqualFold(lhs, rhs)
	case "!=":
		if bothNum {
			return ln != rn
		}
		return !strings.EqualFold(lhs, rhs)
	case ">":
		if bothNum {
			return ln > rn
		}
		return lhs > rhs
	case "<":
		if bothNum {
			return ln < rn
		}
		return lhs < rhs
	case ">=":
		if bothNum {
			return ln >= rn
		}
		return lhs >= rhs
	case "<=":
		if bothNum {
			return ln <= rn
		}
		return lhs <= rhs
	}
	return false
}

func escapePipe(s string) string {
	s = strings.ReplaceAll(s, "|", `\|`)
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r", ""), "\n", " ")
}
