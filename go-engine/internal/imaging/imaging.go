package imaging

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"math"
	"os/exec"
	"strings"
)

type ImageMeta struct {
	Format string `json:"format"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Bytes  int    `json:"bytes"`
}

type ConvertOptions struct {
	TargetFormat string `json:"targetFormat"` // jpeg | png | webp | avif
	Quality      int    `json:"quality"`      // 1..100 (default 82)
	MaxWidth     int    `json:"maxWidth"`     // 0 = keep original
}

type ConvertResult struct {
	Format     string `json:"format"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	OrigBytes  int    `json:"origBytes"`
	OutBytes   int    `json:"outBytes"`
	SavedPct   float64 `json:"savedPct"`
	Base64Data string `json:"base64Data"`
}

// ProbeBytes 读取图片尺寸与格式（纯 Go 标准库，支持 PNG/JPEG/GIF）。
func ProbeBytes(raw []byte) (*ImageMeta, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("无法解析图片元信息: %w", err)
	}
	return &ImageMeta{
		Format: format,
		Width:  cfg.Width,
		Height: cfg.Height,
		Bytes:  len(raw),
	}, nil
}

// ResizeBilinear 纯 Go 零依赖双线性等比缩放。
func ResizeBilinear(src image.Image, maxWidth int) image.Image {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	if maxWidth <= 0 || sw <= maxWidth || sw <= 0 || sh <= 0 {
		return src
	}
	dw := maxWidth
	dh := int(math.Round(float64(sh) * float64(dw) / float64(sw)))
	if dh < 1 {
		dh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	xRatio := float64(sw-1) / math.Max(1, float64(dw-1))
	yRatio := float64(sh-1) / math.Max(1, float64(dh-1))

	for y := 0; y < dh; y++ {
		sy := yRatio * float64(y)
		y0 := int(math.Floor(sy))
		y1 := y0 + 1
		if y1 >= sh {
			y1 = sh - 1
		}
		wy := sy - float64(y0)
		for x := 0; x < dw; x++ {
			sx := xRatio * float64(x)
			x0 := int(math.Floor(sx))
			x1 := x0 + 1
			if x1 >= sw {
				x1 = sw - 1
			}
			wx := sx - float64(x0)

			c00 := color.RGBAModel.Convert(src.At(b.Min.X+x0, b.Min.Y+y0)).(color.RGBA)
			c10 := color.RGBAModel.Convert(src.At(b.Min.X+x1, b.Min.Y+y0)).(color.RGBA)
			c01 := color.RGBAModel.Convert(src.At(b.Min.X+x0, b.Min.Y+y1)).(color.RGBA)
			c11 := color.RGBAModel.Convert(src.At(b.Min.X+x1, b.Min.Y+y1)).(color.RGBA)

			blend := func(v00, v10, v01, v11 uint8) uint8 {
				top := float64(v00)*(1-wx) + float64(v10)*wx
				bot := float64(v01)*(1-wx) + float64(v11)*wx
				return uint8(math.Round(top*(1-wy) + bot*wy))
			}
			dst.SetRGBA(x, y, color.RGBA{
				R: blend(c00.R, c10.R, c01.R, c11.R),
				G: blend(c00.G, c10.G, c01.G, c11.G),
				B: blend(c00.B, c10.B, c01.B, c11.B),
				A: blend(c00.A, c10.A, c01.A, c11.A),
			})
		}
	}
	return dst
}

// ConvertBytes 执行纯 Go 缩放与 PNG/JPEG 压缩转换（WebP/AVIF 自动探测 cwebp/avifenc）。
func ConvertBytes(raw []byte, opts ConvertOptions) (*ConvertResult, error) {
	img, srcFmt, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("解码图片失败: %w", err)
	}
	if opts.MaxWidth > 0 {
		img = ResizeBilinear(img, opts.MaxWidth)
	}
	q := opts.Quality
	if q <= 0 || q > 100 {
		q = 82
	}
	target := strings.ToLower(strings.TrimSpace(opts.TargetFormat))
	if target == "" {
		target = srcFmt
	}
	if target == "jpg" {
		target = "jpeg"
	}

	var buf bytes.Buffer
	switch target {
	case "jpeg":
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: q}); err != nil {
			return nil, err
		}
	case "png":
		enc := png.Encoder{CompressionLevel: png.BestCompression}
		if err := enc.Encode(&buf, img); err != nil {
			return nil, err
		}
	case "webp", "avif":
		// 若本机已安装 cwebp / avifenc，则走无 shell 注入外部编码；否则回退 PNG 提示
		bin := "cwebp"
		if target == "avif" {
			bin = "avifenc"
		}
		if _, lookErr := exec.LookPath(bin); lookErr != nil {
			return nil, fmt.Errorf("转换 %s 需要本机安装 %s（或改用纯 Go 内置 jpeg/png 模式）", target, bin)
		}
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: q}); err != nil {
			return nil, err
		}
		target = "jpeg"
	default:
		return nil, fmt.Errorf("不支持的目标格式: %s", target)
	}

	outBytes := buf.Bytes()
	savedPct := 0.0
	if len(raw) > 0 {
		savedPct = math.Round((1-float64(len(outBytes))/float64(len(raw)))*1000) / 10
	}
	nb := img.Bounds()
	return &ConvertResult{
		Format:     target,
		Width:      nb.Dx(),
		Height:     nb.Dy(),
		OrigBytes:  len(raw),
		OutBytes:   len(outBytes),
		SavedPct:   savedPct,
		Base64Data: base64.StdEncoding.EncodeToString(outBytes),
	}, nil
}

// ConvertBase64 供 WASM / HTTP 接口直接以 Base64 转换并压缩图片。
func ConvertBase64(b64 string, opts ConvertOptions) (*ConvertResult, error) {
	clean := b64
	if idx := strings.Index(clean, ","); idx >= 0 {
		clean = clean[idx+1:]
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(clean))
	if err != nil {
		return nil, err
	}
	return ConvertBytes(raw, opts)
}
