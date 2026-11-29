package widgets

import (
	"fmt"
	"strings"
	"time"

	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
)

type WidgetSnapshot struct {
	Key       string `json:"key"`
	Payload   string `json:"payload"`
	UpdatedAt int64  `json:"updatedAt"`
}

var widgetCache = runtimekit.NewBoundedLRU[string, WidgetSnapshot](32)

// WallpaperURL 生成每日/随机壁纸 URL（带自定义 URL 协议安全过滤）。
func WallpaperURL(mode, customURL string, now time.Time) string {
	c := strings.TrimSpace(customURL)
	if strings.HasPrefix(c, "https://") || strings.HasPrefix(c, "http://") {
		return c
	}
	seed := now.Format("2006-01-02")
	if mode == "random" {
		seed = fmt.Sprintf("%d", now.Unix())
	}
	return "https://picsum.photos/seed/" + seed + "/1920/1080"
}

// CacheWidget 将天气/诗词快照写入有界 LRU 缓存（自动淘汰旧条目，防内存泄漏）。
func CacheWidget(key, payload string, now time.Time) {
	widgetCache.Set(key, WidgetSnapshot{Key: key, Payload: payload, UpdatedAt: now.Unix()})
}

// GetCachedWidget 读取未过期的缓存快照。
func GetCachedWidget(key string, ttl time.Duration, now time.Time) (WidgetSnapshot, bool) {
	snap, ok := widgetCache.Get(key)
	if !ok {
		return WidgetSnapshot{}, false
	}
	if ttl > 0 && now.Unix()-snap.UpdatedAt > int64(ttl.Seconds()) {
		return WidgetSnapshot{}, false
	}
	return snap, true
}
