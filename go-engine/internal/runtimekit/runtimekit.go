package runtimekit

import (
	"bytes"
	"container/list"
	"context"
	"runtime"
	"runtime/debug"
	"sync"
)

const (
	MaxPooledBufCap = 256 * 1024 // 超过 256KB 的大缓冲不放回 Pool，防止内存滞留
	IOBufSize       = 32 * 1024  // 32KB 流式 SHA-256 复用缓冲
)

// ByteBufPool 复用 bytes.Buffer，显著降低高频 JSON / Markdown 拼接时的堆分配与 GC 压力。
var ByteBufPool = sync.Pool{
	New: func() any { return bytes.NewBuffer(make([]byte, 0, 4096)) },
}

func GetByteBuf() *bytes.Buffer {
	b := ByteBufPool.Get().(*bytes.Buffer)
	b.Reset()
	return b
}

func PutByteBuf(b *bytes.Buffer) {
	if b == nil || b.Cap() > MaxPooledBufCap {
		return
	}
	b.Reset()
	ByteBufPool.Put(b)
}

// HashBufPool 复用 32KB 字节切片供 io.CopyBuffer 计算文件 SHA-256，零临时分配。
var HashBufPool = sync.Pool{
	New: func() any {
		buf := make([]byte, IOBufSize)
		return &buf
	},
}

// ConfigureRuntime 设置 Go 软内存上限与 GC 目标百分比（推荐守护进程启动时调用）。
func ConfigureRuntime(memLimitMB int64, gcPercent int) {
	if memLimitMB > 0 {
		debug.SetMemoryLimit(memLimitMB * 1024 * 1024)
	}
	if gcPercent > 0 {
		debug.SetGCPercent(gcPercent)
	}
}

type MemSnapshot struct {
	AllocMB      float64 `json:"allocMB"`
	HeapInuseMB  float64 `json:"heapInuseMB"`
	SysMB        float64 `json:"sysMB"`
	NumGC        uint32  `json:"numGC"`
	NumGoroutine int     `json:"numGoroutine"`
}

// MemStatsSnapshot 采集当前 Go 运行时内存与 Goroutine 快照。
func MemStatsSnapshot() MemSnapshot {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	toMB := func(b uint64) float64 { return float64(int(float64(b)/1024/1024*100)) / 100 }
	return MemSnapshot{
		AllocMB:      toMB(ms.Alloc),
		HeapInuseMB:  toMB(ms.HeapInuse),
		SysMB:        toMB(ms.Sys),
		NumGC:        ms.NumGC,
		NumGoroutine: runtime.NumGoroutine(),
	}
}

// ForceReleaseMemory 主动触发 GC 并向操作系统归还空闲堆内存。
func ForceReleaseMemory() MemSnapshot {
	runtime.GC()
	debug.FreeOSMemory()
	return MemStatsSnapshot()
}

// ParallelMap 受控多核并发执行器：支持 context 取消、按 GOMAXPROCS 限流、零 goroutine 泄漏。
func ParallelMap[T any, R any](ctx context.Context, items []T, workers int, fn func(context.Context, T) R) []R {
	n := len(items)
	out := make([]R, n)
	if n == 0 {
		return out
	}
	if workers <= 0 {
		workers = runtime.GOMAXPROCS(0)
	}
	if workers < 1 {
		workers = 1
	}
	if workers > n {
		workers = n
	}

	jobs := make(chan int, n)
	for i := 0; i < n; i++ {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if ctx.Err() != nil {
					return
				}
				out[idx] = fn(ctx, items[idx])
			}
		}()
	}
	wg.Wait()
	return out
}

type lruEntry[K comparable, V any] struct {
	key K
	val V
}

// BoundedLRU 线程安全的有界 LRU 缓存，防止长时间运行导致内存泄漏。
type BoundedLRU[K comparable, V any] struct {
	mu    sync.Mutex
	cap   int
	ll    *list.List
	index map[K]*list.Element
}

func NewBoundedLRU[K comparable, V any](capacity int) *BoundedLRU[K, V] {
	if capacity <= 0 {
		capacity = 64
	}
	return &BoundedLRU[K, V]{
		cap:   capacity,
		ll:    list.New(),
		index: make(map[K]*list.Element, capacity),
	}
}

func (c *BoundedLRU[K, V]) Get(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.index[key]; ok {
		c.ll.MoveToFront(el)
		return el.Value.(*lruEntry[K, V]).val, true
	}
	var zero V
	return zero, false
}

func (c *BoundedLRU[K, V]) Set(key K, val V) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.index[key]; ok {
		el.Value.(*lruEntry[K, V]).val = val
		c.ll.MoveToFront(el)
		return
	}
	el := c.ll.PushFront(&lruEntry[K, V]{key: key, val: val})
	c.index[key] = el
	if c.ll.Len() > c.cap {
		back := c.ll.Back()
		if back != nil {
			ent := back.Value.(*lruEntry[K, V])
			delete(c.index, ent.key)
			c.ll.Remove(back)
		}
	}
}

func (c *BoundedLRU[K, V]) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ll.Len()
}

func (c *BoundedLRU[K, V]) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ll.Init()
	for k := range c.index {
		delete(c.index, k)
	}
}
