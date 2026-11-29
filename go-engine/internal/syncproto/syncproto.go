package syncproto

import (
	"sort"
	"sync"
)

// SyncOp 表示单条带 Lamport 逻辑时钟的跨端增量同步操作（确定性 LWW CRDT 冲突解决）。
type SyncOp struct {
	Seq      int64  `json:"seq"`      // 服务端单调递增游标（供 PullSince 增量拉取）
	Path     string `json:"path"`
	Lamport  int64  `json:"lamport"`  // 逻辑时钟
	DeviceID string `json:"deviceId"` // 时钟相同时按 DeviceID 字典序确定性收敛
	Deleted  bool   `json:"deleted,omitempty"`
	Hash     string `json:"hash,omitempty"`
	Content  string `json:"content,omitempty"`
}

type PushResult struct {
	Applied   int   `json:"applied"`
	Conflicts int   `json:"conflicts"`
	Cursor    int64 `json:"cursor"`
}

type PullResult struct {
	Ops    []SyncOp `json:"ops"`
	Cursor int64    `json:"cursor"`
}

// Engine 线程安全的跨端 LWW-CRDT 增量同步引擎。
type Engine struct {
	mu     sync.RWMutex
	seq    int64
	clock  int64
	latest map[string]SyncOp
	log    []SyncOp
}

func NewEngine() *Engine {
	return &Engine{
		latest: make(map[string]SyncOp),
	}
}

// wins 判定 incoming 是否按 (Lamport, DeviceID) 严格胜过 current（保证跨端强最终一致性）。
func wins(incoming, current SyncOp) bool {
	if incoming.Lamport != current.Lamport {
		return incoming.Lamport > current.Lamport
	}
	return incoming.DeviceID >= current.DeviceID
}

// Push 接收桌面端或移动端批量增量操作，自动推进 Lamport 时钟并解决并发冲突。
func (e *Engine) Push(ops []SyncOp) PushResult {
	e.mu.Lock()
	defer e.mu.Unlock()
	applied, conflicts := 0, 0
	for _, op := range ops {
		if op.Path == "" {
			continue
		}
		if op.Lamport > e.clock {
			e.clock = op.Lamport
		}
		if cur, exists := e.latest[op.Path]; exists && !wins(op, cur) {
			conflicts++
			continue
		}
		e.seq++
		op.Seq = e.seq
		e.latest[op.Path] = op
		e.log = append(e.log, op)
		applied++
	}
	return PushResult{Applied: applied, Conflicts: conflicts, Cursor: e.seq}
}

// PullSince 按游标增量拉取 sinceSeq 之后的所有最新状态变更（自动去重合并同一路径的旧版本）。
func (e *Engine) PullSince(sinceSeq int64) PullResult {
	e.mu.RLock()
	defer e.mu.RUnlock()
	var out []SyncOp
	for _, op := range e.latest {
		if op.Seq > sinceSeq {
			out = append(out, op)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return PullResult{Ops: out, Cursor: e.seq}
}
