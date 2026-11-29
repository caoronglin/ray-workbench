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
	// Stale write (Lamport=3) must be rejected as conflict
	r2 := eng.Push([]SyncOp{
		{Path: "note.md", Lamport: 3, DeviceID: "mobile", Content: "stale"},
		{Path: "note.md", Lamport: 6, DeviceID: "mobile", Content: "v6-mobile"},
	})
	if r2.Conflicts != 1 || r2.Applied != 1 {
		t.Fatalf("unexpected r2: %+v", r2)
	}
	pulled := eng.PullSince(1)
	if len(pulled.Ops) != 1 || pulled.Ops[0].Content != "v6-mobile" {
		t.Fatalf("unexpected pull result: %+v", pulled)
	}
}
