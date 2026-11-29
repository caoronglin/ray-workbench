package runtimekit

import (
	"context"
	"testing"
)

func TestPoolLRUAndParallelMap(t *testing.T) {
	buf := GetByteBuf()
	buf.WriteString("hello")
	PutByteBuf(buf)

	lru := NewBoundedLRU[string, int](2)
	lru.Set("a", 1)
	lru.Set("b", 2)
	lru.Set("c", 3)
	if _, ok := lru.Get("a"); ok || lru.Len() != 2 {
		t.Fatalf("expected LRU eviction of 'a', len=%d", lru.Len())
	}

	out := ParallelMap(context.Background(), []int{1, 2, 3, 4}, 2, func(_ context.Context, v int) int { return v * 10 })
	if len(out) != 4 || out[3] != 40 {
		t.Fatalf("unexpected ParallelMap output: %+v", out)
	}
	snap := ForceReleaseMemory()
	if snap.NumGoroutine < 1 {
		t.Fatalf("unexpected mem snapshot: %+v", snap)
	}
}
