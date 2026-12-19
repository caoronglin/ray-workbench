package indexstore

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// DocRecord 表示单篇笔记在 WAL 持久化存储中的索引记录。
type DocRecord struct {
	Op      string    `json:"op"` // put | del
	Path    string    `json:"path"`
	Mtime   int64     `json:"mtime"`
	Heading string    `json:"heading,omitempty"`
	Text    string    `json:"text,omitempty"`
	Vec     []float64 `json:"vec,omitempty"`
}

// WALStore 类 Bitcask / BadgerDB 的零外部依赖 Append-Only WAL 增量索引存储：
//   - 持久化追加文件句柄 + O(1) 追加写盘（彻底替代 .rag-index.json 整文件重写）
//   - PutBatch 批量 64KB 缓冲写盘，适合大库初始化索引
//   - 冷启动流式顺序读入内存 Map（支撑 5 万+ 文档毫秒级启动）
//   - Compact() 全量错误校验 + Sync + os.Rename 原子压缩
type WALStore struct {
	mu      sync.RWMutex
	walPath string
	file    *os.File
	records map[string]DocRecord
	logRows int
}

// Open 打开或创建增量 WAL 存储文件，并流式回放至内存。
func Open(walPath string) (*WALStore, error) {
	if err := os.MkdirAll(filepath.Dir(walPath), 0o755); err != nil {
		return nil, err
	}
	s := &WALStore{
		walPath: walPath,
		records: make(map[string]DocRecord, 1024),
	}
	if err := s.replay(); err != nil {
		return nil, err
	}
	if err := s.openAppendFile(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *WALStore) openAppendFile() error {
	f, err := os.OpenFile(s.walPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	s.file = f
	return nil
}

func (s *WALStore) replay() error {
	f, err := os.Open(s.walPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var rec DocRecord
		if err := json.Unmarshal(line, &rec); err != nil {
			continue
		}
		s.logRows++
		if rec.Op == "del" {
			delete(s.records, rec.Path)
		} else {
			s.records[rec.Path] = rec
		}
	}
	return sc.Err()
}

// Put O(1) 增量追加写入单条文档记录（复用持久化文件句柄，零重复 Open/Close 系统调用）。
func (s *WALStore) Put(rec DocRecord) error {
	rec.Op = "put"
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.appendLineLocked(rec); err != nil {
		return err
	}
	s.records[rec.Path] = rec
	s.logRows++
	return nil
}

// PutBatch 批量缓冲追加写入，将多次写盘合并为 64KB 顺序写。
func (s *WALStore) PutBatch(recs []DocRecord) error {
	if len(recs) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file == nil {
		if err := s.openAppendFile(); err != nil {
			return err
		}
	}
	bw := bufio.NewWriterSize(s.file, 64*1024)
	for i := range recs {
		recs[i].Op = "put"
		b, err := json.Marshal(recs[i])
		if err != nil {
			return err
		}
		if _, err := bw.Write(b); err != nil {
			return err
		}
		if err := bw.WriteByte('\n'); err != nil {
			return err
		}
	}
	if err := bw.Flush(); err != nil {
		return err
	}
	for _, rec := range recs {
		s.records[rec.Path] = rec
		s.logRows++
	}
	return nil
}

// Delete 追加墓碑标记并从内存索引移除。
func (s *WALStore) Delete(docPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.appendLineLocked(DocRecord{Op: "del", Path: docPath}); err != nil {
		return err
	}
	delete(s.records, docPath)
	s.logRows++
	return nil
}

func (s *WALStore) appendLineLocked(rec DocRecord) error {
	if s.file == nil {
		if err := s.openAppendFile(); err != nil {
			return err
		}
	}
	b, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	_, err = s.file.Write(b)
	return err
}

// Get O(1) 读取单条记录。
func (s *WALStore) Get(docPath string) (DocRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r, ok := s.records[docPath]
	return r, ok
}

// Count 返回当前活跃文档数与 WAL 总行数（可用于判断是否需要 Compact）。
func (s *WALStore) Count() (active int, walRows int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.records), s.logRows
}

// Close 安全同步并关闭持久化 WAL 文件句柄。
func (s *WALStore) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file == nil {
		return nil
	}
	_ = s.file.Sync()
	err := s.file.Close()
	s.file = nil
	return err
}

// Compact 原子压缩 WAL 日志：仅保留最新活跃记录，fsync 后 os.Rename 替换并重开追加句柄。
func (s *WALStore) Compact() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tmpPath := s.walPath + ".compact.tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	cleanup := func() {
		_ = f.Close()
		_ = os.Remove(tmpPath)
	}
	bw := bufio.NewWriterSize(f, 64*1024)
	for _, rec := range s.records {
		b, err := json.Marshal(rec)
		if err != nil {
			cleanup()
			return err
		}
		if _, err := bw.Write(b); err != nil {
			cleanup()
			return err
		}
		if err := bw.WriteByte('\n'); err != nil {
			cleanup()
			return err
		}
	}
	if err := bw.Flush(); err != nil {
		cleanup()
		return err
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if s.file != nil {
		_ = s.file.Close()
		s.file = nil
	}
	if err := os.Rename(tmpPath, s.walPath); err != nil {
		_ = os.Remove(tmpPath)
		_ = s.openAppendFile()
		return err
	}
	if err := s.openAppendFile(); err != nil {
		return err
	}
	s.logRows = len(s.records)
	return nil
}
