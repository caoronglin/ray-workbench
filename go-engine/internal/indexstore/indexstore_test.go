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
	defer st.Close()

	if err := st.Put(DocRecord{Path: "a.md", Mtime: 100, Text: "v1"}); err != nil {
		t.Fatal(err)
	}
	if err := st.Put(DocRecord{Path: "a.md", Mtime: 200, Text: "v2"}); err != nil {
		t.Fatal(err)
	}
	if err := st.PutBatch([]DocRecord{
		{Path: "b.md", Mtime: 100, Text: "temp"},
		{Path: "c.md", Mtime: 150, Text: "batch"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.Delete("b.md"); err != nil {
		t.Fatal(err)
	}

	active, rows := st.Count()
	if active != 2 || rows != 5 {
		t.Fatalf("expected active=2 rows=5, got active=%d rows=%d", active, rows)
	}
	if err := st.Compact(); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(wal)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()

	active2, rows2 := reopened.Count()
	if active2 != 2 || rows2 != 2 {
		t.Fatalf("expected compacted active=2 rows=2, got active=%d rows=%d", active2, rows2)
	}
	rec, ok := reopened.Get("a.md")
	if !ok || rec.Text != "v2" {
		t.Fatalf("unexpected record after compact: %+v", rec)
	}
	recC, ok := reopened.Get("c.md")
	if !ok || recC.Text != "batch" {
		t.Fatalf("unexpected batch record after reopen: %+v", recC)
	}
}
