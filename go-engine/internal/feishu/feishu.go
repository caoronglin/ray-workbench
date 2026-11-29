package feishu

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strings"
)

// SignWebhook 生成飞书自定义机器人 HMAC-SHA256 签名（官方规范：key = timestamp + "\n" + secret）。
func SignWebhook(timestampSec int64, secret string) string {
	stringToSign := fmt.Sprintf("%d\n%s", timestampSec, secret)
	mac := hmac.New(sha256.New, []byte(stringToSign))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// BuildInteractiveCard 构建飞书互动消息卡片 Payload。
func BuildInteractiveCard(title, markdownBody string, timestampSec int64, secret string) map[string]any {
	payload := map[string]any{
		"msg_type": "interactive",
		"card": map[string]any{
			"header": map[string]any{
				"title":    map[string]any{"tag": "plain_text", "content": title},
				"template": "blue",
			},
			"elements": []map[string]any{
				{"tag": "markdown", "content": markdownBody},
			},
		},
	}
	if secret != "" && timestampSec > 0 {
		payload["timestamp"] = fmt.Sprintf("%d", timestampSec)
		payload["sign"] = SignWebhook(timestampSec, secret)
	}
	return payload
}

// MarkdownToDocxBlocks 将 Markdown 转为飞书云文档基础 Block 结构。
func MarkdownToDocxBlocks(markdown string) []map[string]any {
	var blocks []map[string]any
	for _, line := range strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n") {
		trim := strings.TrimSpace(line)
		if trim == "" {
			continue
		}
		blockType := 2 // text
		content := trim
		if strings.HasPrefix(trim, "# ") {
			blockType = 3
			content = strings.TrimPrefix(trim, "# ")
		} else if strings.HasPrefix(trim, "## ") {
			blockType = 4
			content = strings.TrimPrefix(trim, "## ")
		}
		blocks = append(blocks, map[string]any{
			"block_type": blockType,
			"text":       map[string]any{"elements": []map[string]any{{"text_run": map[string]any{"content": content}}}},
		})
	}
	return blocks
}
