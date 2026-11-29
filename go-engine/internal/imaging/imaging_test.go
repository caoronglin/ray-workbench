package imaging

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestProbeResizeAndConvert(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 120, 60))
	for y := 0; y < 60; y++ {
		for x := 0; x < 120; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x * 2), G: uint8(y * 4), B: 180, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}

	meta, err := ProbeBytes(pngBuf.Bytes())
	if err != nil || meta.Width != 120 || meta.Height != 60 || meta.Format != "png" {
		t.Fatalf("unexpected probe: %+v, err=%v", meta, err)
	}

	res, err := ConvertBytes(pngBuf.Bytes(), ConvertOptions{TargetFormat: "jpeg", Quality: 80, MaxWidth: 60})
	if err != nil {
		t.Fatalf("ConvertBytes error: %v", err)
	}
	if res.Format != "jpeg" || res.Width != 60 || res.Height != 30 || res.OutBytes == 0 {
		t.Fatalf("unexpected convert result: %+v", res)
	}
}
