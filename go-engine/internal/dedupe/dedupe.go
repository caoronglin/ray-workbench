package dedupe

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
)

type FileInfo struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	Hash string `json:"hash"`
}

type DuplicateGroup struct {
	Hash  string     `json:"hash"`
	Size  int64      `json:"size"`
	Files []FileInfo `json:"files"`
}

type Report struct {
	TotalScanned int              `json:"totalScanned"`
	HashedCount  int              `json:"hashedCount"`
	Groups       []DuplicateGroup `json:"groups"`
}

// ScanVaultDuplicates 两阶段高并发去重：Phase 1 按 Size 预筛淘汰唯一大小文件，Phase 2 Goroutine Worker Pool 并发 SHA-256。
func ScanVaultDuplicates(rootDir string, workers int) (*Report, error) {
	if workers <= 0 {
		workers = runtime.NumCPU()
		if workers < 4 {
			workers = 4
		}
	}

	bySize := make(map[int64][]FileInfo)
	total := 0
	err := filepath.WalkDir(rootDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == ".obsidian" || name == ".trash" || name == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(strings.ToLower(d.Name()), ".md") {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() == 0 {
			return nil
		}
		total++
		rel, _ := filepath.Rel(rootDir, path)
		bySize[info.Size()] = append(bySize[info.Size()], FileInfo{
			Path: filepath.ToSlash(rel),
			Size: info.Size(),
		})
		return nil
	})
	if err != nil {
		return nil, err
	}

	var candidates []FileInfo
	for _, list := range bySize {
		if len(list) >= 2 {
			candidates = append(candidates, list...)
		}
	}

	jobs := make(chan FileInfo, len(candidates))
	results := make(chan FileInfo, len(candidates))
	var wg sync.WaitGroup

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				h, err := hashFileSHA256(filepath.Join(rootDir, filepath.FromSlash(item.Path)))
				if err == nil {
					item.Hash = h
					results <- item
				}
			}
		}()
	}

	for _, c := range candidates {
		jobs <- c
	}
	close(jobs)
	wg.Wait()
	close(results)

	byHash := make(map[string][]FileInfo)
	hashed := 0
	for res := range results {
		hashed++
		byHash[res.Hash] = append(byHash[res.Hash], res)
	}

	var groups []DuplicateGroup
	for h, list := range byHash {
		if len(list) < 2 {
			continue
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Path < list[j].Path })
		groups = append(groups, DuplicateGroup{Hash: h, Size: list[0].Size, Files: list})
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i].Size > groups[j].Size })

	return &Report{
		TotalScanned: total,
		HashedCount:  hashed,
		Groups:       groups,
	}, nil
}

func hashFileSHA256(absPath string) (string, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	bufPtr := runtimekit.HashBufPool.Get().(*[]byte)
	defer runtimekit.HashBufPool.Put(bufPtr)
	if _, err := io.CopyBuffer(h, f, *bufPtr); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
