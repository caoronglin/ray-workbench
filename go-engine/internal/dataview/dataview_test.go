package dataview

import (
	"strings"
	"testing"
)

func TestDqlParseExecuteAndExport(t *testing.T) {
	inline := ParseInlineFields("author:: Ada\nScore [rating:: 9.5]\n__proto__:: evil\n```js\nfake:: 1\n```")
	if inline["author"] != "Ada" || inline["rating"] != "9.5" || inline["__proto__"] != "" || inline["fake"] != "" {
		t.Fatalf("unexpected inline fields: %+v", inline)
	}

	q := ParseQuery("TABLE rating AS \"评分\"\nFROM \"books\"\nWHERE rating > 8\nSORT rating DESC\nLIMIT 1")
	rows := Execute(q, []NoteRecord{
		{File: FileMeta{Name: "A", Path: "books/A.md", Folder: "books"}, Fields: map[string]string{"rating": "8.5"}},
		{File: FileMeta{Name: "B", Path: "books/B.md", Folder: "books"}, Fields: map[string]string{"rating": "9.4"}},
		{File: FileMeta{Name: "C", Path: "other/C.md", Folder: "other"}, Fields: map[string]string{"rating": "9.9"}},
	})
	if len(rows) != 1 || rows[0].File.Name != "B" {
		t.Fatalf("unexpected rows: %+v", rows)
	}
	md := ToMarkdownTable(q.Columns, rows)
	if !strings.Contains(md, "[[B]]") || !strings.Contains(md, "9.4") {
		t.Fatalf("unexpected markdown table: %s", md)
	}
}
