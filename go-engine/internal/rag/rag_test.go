package rag

import "testing"

func TestInvertedIndexSearch(t *testing.T) {
	chunks := []Chunk{
		{Path: "notes/other.md", Heading: "Intro", Text: "knowledge graph overview"},
		{Path: "notes/knowledge.md", Heading: "Core", Text: "knowledge graph details"},
		{Path: "notes/draft.md", Heading: "knowledge", Text: "knowledge graph draft"},
	}
	idx := BuildInvertedIndex(chunks)
	hits := idx.Search(`"knowledge graph" -draft .md`, 5)
	if len(hits) != 2 {
		t.Fatalf("expected 2 hits, got %d", len(hits))
	}
	if hits[0].Chunk.Path != "notes/knowledge.md" {
		t.Fatalf("expected filename match top1, got %s", hits[0].Chunk.Path)
	}
}
