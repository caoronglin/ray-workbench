package graph

import (
	"strings"
	"testing"
)

func TestBuildKnowledgeGraph(t *testing.T) {
	rep := BuildKnowledgeGraph(map[string]string{
		"A": "links to [[B]]",
		"B": "back to [[A]]",
		"Orphan": "no links",
	}, 50)
	if rep.EdgeCount != 2 || len(rep.Orphans) != 1 || rep.Orphans[0] != "Orphan" {
		t.Fatalf("unexpected graph report: %+v", rep)
	}
	if !strings.Contains(rep.Mermaid, "graph TD") {
		t.Fatalf("unexpected mermaid: %s", rep.Mermaid)
	}
}
