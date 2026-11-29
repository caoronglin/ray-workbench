package feishu

import "testing"

func TestFeishuSignAndBlocks(t *testing.T) {
	sig := SignWebhook(1700000000, "secret-key")
	if sig == "" {
		t.Fatal("expected non-empty signature")
	}
	blocks := MarkdownToDocxBlocks("# Heading\nParagraph")
	if len(blocks) != 2 {
		t.Fatalf("expected 2 blocks, got %d", len(blocks))
	}
}
