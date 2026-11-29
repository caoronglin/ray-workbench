package bases

import (
	"path/filepath"
	"strings"

	"github.com/caoronglin/obsidian-workbench-go/internal/assets"
)

// DiscoverBases 筛选 Vault 中的 .base / .duowei 多维表格文件。
func DiscoverBases(allPaths []string) []string {
	var out []string
	for _, p := range allPaths {
		ext := strings.ToLower(filepath.Ext(p))
		if ext == ".base" || ext == ".duowei" {
			out = append(out, filepath.ToSlash(p))
		}
	}
	return out
}

// DefaultBaseCSS 返回内置嵌入的 bases.css 统一样式。
func DefaultBaseCSS() string {
	css, err := assets.ReadText("bases.css")
	if err != nil {
		return ""
	}
	return css
}
