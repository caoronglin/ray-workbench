package assets

import (
	"embed"
	"io/fs"
	"path"
)

// StaticFS 通过 Go 原生 //go:embed 将模板与样式静态资源直接编译进二进制/WASM，零磁盘 I/O。
//
//go:embed static/*
var StaticFS embed.FS

// ReadText 读取内置静态文本资源（如 "daily.md"、"project.md"、"year_goal.md"、"bases.css"）。
func ReadText(name string) (string, error) {
	raw, err := StaticFS.ReadFile(path.Join("static", path.Clean("/"+name)))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// ListNames 列出全部已嵌入静态资源文件名。
func ListNames() ([]string, error) {
	entries, err := fs.ReadDir(StaticFS, "static")
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return names, nil
}
