package dedupe

import (
	"os"
	"path/filepath"
	"testing"
)

func TestScanVaultDuplicates(t *testing.T) {
	dir := t.TempDir()
	// 2 个相同内容附件 + 1 个唯一大小附件 + 1 个应被跳过的 .md
	if err := os.WriteFile(filepath.Join(dir, "a.bin"), []byte("identical-payload-12345"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "b.bin"), []byte("identical-payload-12345"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "unique.bin"), []byte("unique-size-only"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "note.md"), []byte("identical-payload-12345"), 0o644); err != nil {
		t.Fatal(err)
	}

	rep, err := ScanVaultDuplicates(dir, 4)
	if err != nil {
		t.Fatalf("ScanVaultDuplicates error: %v", err)
	}
	if rep.TotalScanned != 3 {
		t.Fatalf("expected 3 non-md files scanned, got %d", rep.TotalScanned)
	}
	if rep.HashedCount != 2 {
		t.Fatalf("expected size pre-filter to hash only 2 files, got %d", rep.HashedCount)
	}
	if len(rep.Groups) != 1 || len(rep.Groups[0].Files) != 2 {
		t.Fatalf("expected 1 duplicate group with 2 files, got %+v", rep.Groups)
	}
}
