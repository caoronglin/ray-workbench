package protocol

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

const MaxBodyBytes = 10 << 20 // 10 MiB 单次请求体上限，防恶意大包 OOM

// Envelope 统一前后端 RPC 响应信封（对齐 WASM 与 HTTP Daemon）。
type Envelope struct {
	OK         bool   `json:"ok"`
	ReqID      string `json:"reqId,omitempty"`
	Engine     string `json:"engine"`
	DurationMs int64  `json:"durationMs"`
	Data       any    `json:"data,omitempty"`
	Error      *ErrInfo `json:"error,omitempty"`
}

type ErrInfo struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func WriteOK(w http.ResponseWriter, reqID string, start time.Time, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if reqID != "" {
		w.Header().Set("X-Request-Id", reqID)
	}
	_ = json.NewEncoder(w).Encode(Envelope{
		OK:         true,
		ReqID:      reqID,
		Engine:     "go-daemon",
		DurationMs: time.Since(start).Milliseconds(),
		Data:       data,
	})
}

func WriteError(w http.ResponseWriter, reqID string, start time.Time, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if reqID != "" {
		w.Header().Set("X-Request-Id", reqID)
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(Envelope{
		OK:         false,
		ReqID:      reqID,
		Engine:     "go-daemon",
		DurationMs: time.Since(start).Milliseconds(),
		Error:      &ErrInfo{Code: code, Message: msg},
	})
}

// IsAllowedOrigin 仅允许 Obsidian 宿主与本机回环来源，阻断恶意网页 CSRF 访问本地端口。
func IsAllowedOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	o := strings.ToLower(strings.TrimSpace(origin))
	return o == "app://obsidian.md" ||
		o == "capacitor://localhost" ||
		strings.HasPrefix(o, "http://127.0.0.1") ||
		strings.HasPrefix(o, "http://localhost")
}

// SecurityMiddleware 统一鉴权（常数时间比对）、CORS 校验、请求体上限与 Panic 兜底。
func SecurityMiddleware(token string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := r.Header.Get("X-Request-Id")
		if reqID == "" {
			reqID = fmt.Sprintf("owb-%d", start.UnixNano())
		}

		origin := r.Header.Get("Origin")
		if !IsAllowedOrigin(origin) {
			WriteError(w, reqID, start, http.StatusForbidden, "FORBIDDEN_ORIGIN", "禁止非本机/非 Obsidian 来源跨域访问")
			return
		}
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-OWB-Token, X-Request-Id")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if token != "" && r.URL.Path != "/health" {
			got := r.Header.Get("X-OWB-Token")
			if got == "" && r.URL.Path == "/api/events" {
				// 浏览器 EventSource 无法附加自定义请求头，仅对 SSE 端点允许查询参数令牌降级
				got = r.URL.Query().Get("token")
			}
			if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
				WriteError(w, reqID, start, http.StatusUnauthorized, "UNAUTHORIZED", "缺少或无效的 X-OWB-Token")
				return
			}
		}

		r.Body = http.MaxBytesReader(w, r.Body, MaxBodyBytes)
		defer func() {
			if rec := recover(); rec != nil {
				WriteError(w, reqID, start, http.StatusInternalServerError, "PANIC_RECOVERED", fmt.Sprintf("%v", rec))
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// EventBus 轻量级 SSE 进度广播器（供大库去重、体检、索引任务实时推送前端进度）。
type EventBus struct {
	mu   sync.RWMutex
	subs map[chan string]struct{}
}

func NewEventBus() *EventBus {
	return &EventBus{subs: make(map[chan string]struct{})}
}

func (b *EventBus) Subscribe() chan string {
	ch := make(chan string, 16)
	b.mu.Lock()
	b.subs[ch] = struct{}{}
	b.mu.Unlock()
	return ch
}

func (b *EventBus) Unsubscribe(ch chan string) {
	b.mu.Lock()
	if _, ok := b.subs[ch]; ok {
		delete(b.subs, ch)
		close(ch)
	}
	b.mu.Unlock()
}

func (b *EventBus) Publish(eventType string, payload any) {
	raw, err := json.Marshal(map[string]any{"type": eventType, "ts": time.Now().UnixMilli(), "payload": payload})
	if err != nil {
		return
	}
	msg := string(raw)
	b.mu.RLock()
	for ch := range b.subs {
		select {
		case ch <- msg:
		default:
			// 慢消费者丢弃旧帧，绝不阻塞工作线程
		}
	}
	b.mu.RUnlock()
}
