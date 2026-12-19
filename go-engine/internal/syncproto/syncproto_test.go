package syncproto

import "testing"

func TestCRDTConflictResolutionAndPullSince(t *testing.T) {
	eng := NewEngine()
	r1 := eng.Push([]SyncOp{
		{Path: "note.md", Lamport: 5, DeviceID: "desktop", Content: "v5"},
	})
	if r1.Applied != 1 || r1.Cursor != 1 {
		t.Fatalf("unexpected r1: %+v", r1)
	}
	// Duplicate retry (same Lamport & DeviceID) must be idempotent
	rDup := eng.Push([]SyncOp{
		{Path: "note.md", Lamport: 5, DeviceID: "desktop", Content: "v5"},
	})
	if rDup.Applied != 0 || rDup.Conflicts != 1 || rDup.Cursor != 1 {
		t.Fatalf("expected idempotent retry, got: %+v", rDup)
	}
	// Stale write (Lamport=3) must be rejected as conflict; newer write applies
	r2 := eng.Push([]SyncOp{
		{Path: "note.md", Lamport: 3, DeviceID: "mobile", Content: "stale"},
		{Path: "note.md", Lamport: 6, DeviceID: "mobile", Content: "v6-mobile"},
	})
	if r2.Conflicts != 1 || r2.Applied != 1 {
		t.Fatalf("unexpected r2: %+v", r2)
	}
	// Deterministic DeviceID tie-break at equal Lamport=6 ("tablet" > "mobile")
	rTie := eng.Push([]SyncOp{
		{Path: "note.md", Lamport: 6, DeviceID: "tablet", Content: "v6-tablet"},
	})
	if rTie.Applied != 1 {
		t.Fatalf("expected tie-break winner to apply, got: %+v", rTie)
	}
	pulled := eng.PullSince(1)
	if len(pulled.Ops) != 1 || pulled.Ops[0].Content != "v6-tablet" {
		t.Fatalf("unexpected pull result: %+v", pulled)
	}
}
