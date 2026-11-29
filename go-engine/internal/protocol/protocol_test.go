package protocol

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSecurityMiddlewareAndEventBus(t *testing.T) {
	if !IsAllowedOrigin("app://obsidian.md") || !IsAllowedOrigin("http://127.0.0.1:27124") {
		t.Fatal("expected obsidian and loopback origins allowed")
	}
	if IsAllowedOrigin("https://evil.example.com") {
		t.Fatal("expected external origin blocked")
	}

	bus := NewEventBus()
	ch := bus.Subscribe()
	bus.Publish("progress", map[string]int{"done": 5, "total": 10})
	msg := <-ch
	if msg == "" {
		t.Fatal("expected SSE event payload")
	}
	bus.Unsubscribe(ch)

	mw := SecurityMiddleware("tok", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WriteOK(w, r.Header.Get("X-Request-Id"), time.Now(), map[string]bool{"ok": true})
	}))

	// 1. Unauthorized -> 401
	req1 := httptest.NewRequest(http.MethodGet, "/api/dedupe", nil)
	rec1 := httptest.NewRecorder()
	mw.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec1.Code)
	}

	// 2. Authorized with X-OWB-Token -> 200
	req2 := httptest.NewRequest(http.MethodGet, "/api/dedupe", nil)
	req2.Header.Set("X-OWB-Token", "tok")
	rec2 := httptest.NewRecorder()
	mw.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec2.Code)
	}
}
