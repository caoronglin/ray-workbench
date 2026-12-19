package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/caoronglin/obsidian-workbench-go/internal/attachments"
	"github.com/caoronglin/obsidian-workbench-go/internal/dataview"
	"github.com/caoronglin/obsidian-workbench-go/internal/dedupe"
	"github.com/caoronglin/obsidian-workbench-go/internal/doctor"
	"github.com/caoronglin/obsidian-workbench-go/internal/graph"
	"github.com/caoronglin/obsidian-workbench-go/internal/imaging"
	"github.com/caoronglin/obsidian-workbench-go/internal/linter"
	"github.com/caoronglin/obsidian-workbench-go/internal/protocol"
	"github.com/caoronglin/obsidian-workbench-go/internal/rag"
	"github.com/caoronglin/obsidian-workbench-go/internal/indexstore"
	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
	"github.com/caoronglin/obsidian-workbench-go/internal/syncproto"
	"github.com/caoronglin/obsidian-workbench-go/internal/vaultcrypto"
)

func main() {
	runtimekit.ConfigureRuntime(512, 100)
	if len(os.Args) < 2 {
		fmt.Println("Usage: workbenchd <serve|dedupe|lint> [flags]")
		os.Exit(1)
	}

	switch os.Args[1] {
	case "dedupe":
		fs := flag.NewFlagSet("dedupe", flag.ExitOnError)
		dir := fs.String("vault", ".", "Obsidian vault directory")
		workers := fs.Int("workers", 0, "Goroutine worker count")
		_ = fs.Parse(os.Args[2:])
		rep, err := dedupe.ScanVaultDuplicates(*dir, *workers)
		if err != nil {
			log.Fatal(err)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(rep)

	case "lint":
		fs := flag.NewFlagSet("lint", flag.ExitOnError)
		file := fs.String("file", "", "Markdown file to lint")
		fix := fs.Bool("fix", false, "Format file in place")
		_ = fs.Parse(os.Args[2:])
		raw, err := os.ReadFile(*file)
		if err != nil {
			log.Fatal(err)
		}
		if *fix {
			next, changed := linter.FormatMarkdown(string(raw))
			if changed {
				if err := os.WriteFile(*file, []byte(next), 0o644); err != nil {
					log.Fatal(err)
				}
			}
			fmt.Printf("formatted=%v\n", changed)
			return
		}
		_ = json.NewEncoder(os.Stdout).Encode(linter.LintMarkdown(string(raw)))

	case "serve":
		fs := flag.NewFlagSet("serve", flag.ExitOnError)
		addr := fs.String("addr", "127.0.0.1:27124", "Local bind address (loopback only)")
		vault := fs.String("vault", ".", "Obsidian vault directory")
		token := fs.String("token", os.Getenv("OWB_DAEMON_TOKEN"), "Optional X-OWB-Token for local auth")
		_ = fs.Parse(os.Args[2:])
		startHTTPServer(*addr, *vault, *token)

	default:
		fmt.Fprintf(os.Stderr, "Unknown subcommand: %s\n", os.Args[1])
		os.Exit(1)
	}
}

func startHTTPServer(addr, vaultDir, token string) {
	bus := protocol.NewEventBus()
	syncEng := syncproto.NewEngine()
	walPath := filepath.Join(vaultDir, ".obsidian", "plugins", "obsidian-workbench", "index.wal")
	walStore, walErr := indexstore.Open(walPath)
	if walErr != nil {
		log.Printf("[workbenchd] warn: failed to open WAL %s: %v", walPath, walErr)
	} else {
		defer func() { _ = walStore.Close() }()
	}
	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]any{
			"version": "4.8.0-go-daemon",
			"vault":   vaultDir,
			"mem":     runtimekit.MemStatsSnapshot(),
		})
	})

	// SSE 实时进度推送端点（GET /api/events）
	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), time.Now(), http.StatusInternalServerError, "NO_FLUSHER", "streaming unsupported")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		ch := bus.Subscribe()
		defer bus.Unsubscribe(ch)
		fmt.Fprintf(w, "data: {\"type\":\"connected\"}\n\n")
		flusher.Flush()
		for {
			select {
			case <-r.Context().Done():
				return
			case msg, alive := <-ch:
				if !alive {
					return
				}
				fmt.Fprintf(w, "data: %s\n\n", msg)
				flusher.Flush()
			}
		}
	})

	mux.HandleFunc("/api/runtime/stats", func(w http.ResponseWriter, r *http.Request) {
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), time.Now(), runtimekit.MemStatsSnapshot())
	})
	mux.HandleFunc("/api/runtime/gc", func(w http.ResponseWriter, r *http.Request) {
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), time.Now(), runtimekit.ForceReleaseMemory())
	})
	mux.HandleFunc("/api/dedupe", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		bus.Publish("task:start", map[string]string{"task": "dedupe"})
		rep, err := dedupe.ScanVaultDuplicates(vaultDir, 0)
		if err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusInternalServerError, "DEDUPE_ERROR", err.Error())
			return
		}
		bus.Publish("task:done", map[string]any{"task": "dedupe", "groups": len(rep.Groups)})
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, rep)
	})
	mux.HandleFunc("/api/rag/bm25", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Query  string      `json:"query"`
			Chunks []rag.Chunk `json:"chunks"`
			TopK   int         `json:"topK"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, rag.BuildInvertedIndex(req.Chunks).Search(req.Query, req.TopK))
	})
	mux.HandleFunc("/api/dataview/query", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Source  string                `json:"source"`
			Records []dataview.NoteRecord `json:"records"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		q := dataview.ParseQuery(req.Source)
		rows := dataview.Execute(q, req.Records)
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]any{
			"query": q, "rows": rows, "markdown": dataview.ToMarkdownTable(q.Columns, rows),
		})
	})
	mux.HandleFunc("/api/attachments/plan", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Paths     []string `json:"paths"`
			TargetDir string   `json:"targetDir"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]any{
			"organize": attachments.PlanOrganize(req.Paths, req.TargetDir),
			"pairs":    attachments.FindConvertPairs(req.Paths),
		})
	})
	mux.HandleFunc("/api/image/convert", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Base64 string                 `json:"base64"`
			Opts   imaging.ConvertOptions `json:"opts"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		res, err := imaging.ConvertBase64(req.Base64, req.Opts)
		if err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "IMAGE_ERROR", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, res)
	})
	mux.HandleFunc("/api/graph/build", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Notes    map[string]string `json:"notes"`
			MaxEdges int               `json:"maxEdges"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, graph.BuildKnowledgeGraph(req.Notes, req.MaxEdges))
	})
	mux.HandleFunc("/api/doctor/check", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Notes []doctor.NoteInput `json:"notes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, doctor.RunHealthCheck(r.Context(), req.Notes))
	})

	// CRDT 跨端增量同步端点（/api/sync/push & /api/sync/pull?since=N）
	mux.HandleFunc("/api/sync/push", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Ops []syncproto.SyncOp `json:"ops"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		res := syncEng.Push(req.Ops)
		bus.Publish("sync:push", res)
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, res)
	})
	mux.HandleFunc("/api/sync/pull", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, syncEng.PullSince(since))
	})

	// WAL 增量持久化索引端点（/api/index/put、/api/index/batch & /api/index/compact）
	mux.HandleFunc("/api/index/batch", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		if walStore == nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusServiceUnavailable, "WAL_UNAVAILABLE", "WAL store not initialized")
			return
		}
		var req struct {
			Records []indexstore.DocRecord `json:"records"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		if err := walStore.PutBatch(req.Records); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusInternalServerError, "WAL_WRITE_ERROR", err.Error())
			return
		}
		active, rows := walStore.Count()
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]int{"active": active, "walRows": rows})
	})
	mux.HandleFunc("/api/index/put", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		if walStore == nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusServiceUnavailable, "WAL_UNAVAILABLE", "WAL store not initialized")
			return
		}
		var rec indexstore.DocRecord
		if err := json.NewDecoder(r.Body).Decode(&rec); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		if err := walStore.Put(rec); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusInternalServerError, "WAL_WRITE_ERROR", err.Error())
			return
		}
		active, rows := walStore.Count()
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]int{"active": active, "walRows": rows})
	})
	mux.HandleFunc("/api/index/compact", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		if walStore == nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusServiceUnavailable, "WAL_UNAVAILABLE", "WAL store not initialized")
			return
		}
		if err := walStore.Compact(); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusInternalServerError, "WAL_COMPACT_ERROR", err.Error())
			return
		}
		active, rows := walStore.Count()
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]int{"active": active, "walRows": rows})
	})

	// VaultCrypto AES-256-GCM 端点
	mux.HandleFunc("/api/crypto/encrypt", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Plaintext  string `json:"plaintext"`
			Passphrase string `json:"passphrase"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		out, err := vaultcrypto.EncryptMarkdown(req.Plaintext, req.Passphrase, vaultcrypto.DefaultIterations)
		if err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "CRYPTO_ERROR", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]string{"markdown": out})
	})
	mux.HandleFunc("/api/crypto/decrypt", func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var req struct {
			Markdown   string `json:"markdown"`
			Passphrase string `json:"passphrase"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		out, err := vaultcrypto.DecryptMarkdown(req.Markdown, req.Passphrase)
		if err != nil {
			protocol.WriteError(w, r.Header.Get("X-Request-Id"), start, http.StatusUnauthorized, "DECRYPT_FAILED", err.Error())
			return
		}
		protocol.WriteOK(w, r.Header.Get("X-Request-Id"), start, map[string]string{"plaintext": out})
	})

	srv := &http.Server{
		Addr:              addr,
		Handler:           protocol.SecurityMiddleware(token, mux),
		ReadHeaderTimeout: 5 * time.Second,
	}

	// Graceful Shutdown：收到 SIGINT/SIGTERM 后等待在途请求安全完成
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-stop
		log.Println("[workbenchd] shutting down gracefully...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()

	log.Printf("[workbenchd] listening on http://%s (vault=%s, tokenAuth=%v)", addr, vaultDir, token != "")
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
