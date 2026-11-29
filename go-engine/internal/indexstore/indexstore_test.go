package indexstore

import (
	"path/filepath"
	"testing"
)

func TestWALStoreIncrementalAndCompact(t *testing.T) {
	wal := filepath.Join(t.TempDir(), "rag.wal")
	st, err := Open(wal)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Put(DocRecord{Path: "a.md", Mtime: 100, Text: "v1"})
	_ = st.Put(DocRecord{Path: "a.md", Mtime: 200, Text: "v2"})
	_ = st.Put(DocRecord{Path: "b.md", Mtime: 100, Text: "temp"})
	_ = st.Delete("b.md")

	active, rows := st.Count()
	if active != 1 || rows != 4 {
		t.Fatalf("expected active=1 rows=4, got active=%d rows=%d", active, rows)
	}
	if err := st.Compact(); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(wal)
	if err != nil {
		t.Fatal(err)
	}
	active2, rows2 := reopened.Count()
	if active2 != 1 || rows2 != 1 {
		t.Fatalf("expected compacted active=1 rows=1, got active=%d rows=%d", active2, rows2)
	}
	rec, ok := reopened.Get("a.md")
	if !ok || rec.Text != "v2" {
		t.Fatalf("unexpected record after compact: %+v", rec)
	}
}
