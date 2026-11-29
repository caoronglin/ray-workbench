//go:build js && wasm

package main

import (
	"encoding/json"
	"context"
	"syscall/js"
	"time"

	"github.com/caoronglin/obsidian-workbench-go/internal/academic"
	"github.com/caoronglin/obsidian-workbench-go/internal/attachments"
	"github.com/caoronglin/obsidian-workbench-go/internal/dataview"
	"github.com/caoronglin/obsidian-workbench-go/internal/feishu"
	"github.com/caoronglin/obsidian-workbench-go/internal/imaging"
	"github.com/caoronglin/obsidian-workbench-go/internal/linter"
	"github.com/caoronglin/obsidian-workbench-go/internal/quarto"
	"github.com/caoronglin/obsidian-workbench-go/internal/quiz"
	"github.com/caoronglin/obsidian-workbench-go/internal/rag"
	"github.com/caoronglin/obsidian-workbench-go/internal/stats"
	"github.com/caoronglin/obsidian-workbench-go/internal/templater"
	"github.com/caoronglin/obsidian-workbench-go/internal/assets"
	"github.com/caoronglin/obsidian-workbench-go/internal/doctor"
	"github.com/caoronglin/obsidian-workbench-go/internal/goals"
	"github.com/caoronglin/obsidian-workbench-go/internal/graph"
	"github.com/caoronglin/obsidian-workbench-go/internal/privacy"
	"github.com/caoronglin/obsidian-workbench-go/internal/runtimekit"
	"github.com/caoronglin/obsidian-workbench-go/internal/scaffold"
	"github.com/caoronglin/obsidian-workbench-go/internal/vaultcrypto"
	"github.com/caoronglin/obsidian-workbench-go/internal/zotero"
)

func toJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return `{"error":"marshal failed"}`
	}
	return string(b)
}

func main() {
	api := js.Global().Get("Object").New()
	api.Set("version", "4.4.0-go-wasm")

	// 1. RAG 倒排索引加权 BM25
	api.Set("bm25Search", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return "[]"
		}
		var chunks []rag.Chunk
		if err := json.Unmarshal([]byte(args[1].String()), &chunks); err != nil {
			return "[]"
		}
		topK := 20
		if len(args) >= 3 && args[2].Int() > 0 {
			topK = args[2].Int()
		}
		return toJSON(rag.BuildInvertedIndex(chunks).Search(args[0].String(), topK))
	}))

	// 2. Dataview DQL 查询与静态表格导出
	api.Set("runDql", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return "{}"
		}
		q := dataview.ParseQuery(args[0].String())
		var recs []dataview.NoteRecord
		if err := json.Unmarshal([]byte(args[1].String()), &recs); err != nil {
			return "{}"
		}
		rows := dataview.Execute(q, recs)
		return toJSON(map[string]any{"query": q, "rows": rows, "markdown": dataview.ToMarkdownTable(q.Columns, rows)})
	}))

	// 3. Obsidian Linter 静态检查与安全格式化
	api.Set("lintMarkdown", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "[]"
		}
		return toJSON(linter.LintMarkdown(args[0].String()))
	}))
	api.Set("formatMarkdown", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "{}"
		}
		next, changed := linter.FormatMarkdown(args[0].String())
		return toJSON(map[string]any{"text": next, "changed": changed})
	}))

	// 4. Zotero 多格式引用
	api.Set("zoteroFormatCitation", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return ""
		}
		var it zotero.Item
		if err := json.Unmarshal([]byte(args[0].String()), &it); err != nil {
			return ""
		}
		style := "author-year"
		if len(args) >= 2 {
			style = args[1].String()
		}
		return zotero.FormatCitation(it, style)
	}))

	// 5. SM-2 闪卡
	api.Set("sm2Next", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return "{}"
		}
		var st quiz.CardState
		_ = json.Unmarshal([]byte(args[0].String()), &st)
		return toJSON(quiz.NextSM2(st, args[1].Int()))
	}))

	// 6. Academic 公式校验 & LaTeX->Typst
	api.Set("validateFormulas", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "[]"
		}
		return toJSON(academic.ValidateFormulas(args[0].String()))
	}))
	api.Set("latexToTypst", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return ""
		}
		return academic.LatexToTypst(args[0].String())
	}))

	// 7. Quarto 渲染 HTML / LaTeX
	api.Set("quartoRenderHTML", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return ""
		}
		var opts quarto.ExportOptions
		if len(args) >= 2 {
			_ = json.Unmarshal([]byte(args[1].String()), &opts)
		}
		return quarto.RenderHTML(args[0].String(), opts)
	}))

	// 8. Templater 安全白名单渲染
	api.Set("renderTemplate", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return "{}"
		}
		var ctx templater.Context
		_ = json.Unmarshal([]byte(args[1].String()), &ctx)
		out, err := templater.Render(args[0].String(), ctx)
		if err != nil {
			return toJSON(map[string]any{"ok": false, "error": err.Error()})
		}
		return toJSON(map[string]any{"ok": true, "text": out})
	}))

	// 9. Feishu Webhook 签名与 Docx 块转换
	api.Set("feishuSignWebhook", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return ""
		}
		return feishu.SignWebhook(int64(args[0].Float()), args[1].String())
	}))

	// 10. Stats 热力图与近 7 日周报
	api.Set("buildWeeklyReview", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "{}"
		}
		var notes []stats.NoteStat
		_ = json.Unmarshal([]byte(args[0].String()), &notes)
		sess, mins := 0, 0
		if len(args) >= 3 {
			sess, mins = args[1].Int(), args[2].Int()
		}
		return toJSON(stats.BuildWeeklyReview(notes, sess, mins, time.Now()))
	}))

	// 11. Attachments 孤儿与坏引用审计
	api.Set("auditAttachments", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return "{}"
		}
		var paths []string
		var bodies map[string]string
		_ = json.Unmarshal([]byte(args[0].String()), &paths)
		_ = json.Unmarshal([]byte(args[1].String()), &bodies)
		return toJSON(attachments.AuditAttachments(paths, bodies))
	}))

	// 12. Attachments 归档规划 & 转码残留扫描 + Imaging 纯 Go 缩放压缩转换
	api.Set("planOrganizeAttachments", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "[]"
		}
		var paths []string
		_ = json.Unmarshal([]byte(args[0].String()), &paths)
		dir := "assets"
		if len(args) >= 2 && args[1].String() != "" {
			dir = args[1].String()
		}
		return toJSON(attachments.PlanOrganize(paths, dir))
	}))
	api.Set("findConvertPairs", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "[]"
		}
		var paths []string
		_ = json.Unmarshal([]byte(args[0].String()), &paths)
		return toJSON(attachments.FindConvertPairs(paths))
	}))
	api.Set("convertImageBase64", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return `{"ok":false,"error":"missing args"}`
		}
		var opts imaging.ConvertOptions
		_ = json.Unmarshal([]byte(args[1].String()), &opts)
		res, err := imaging.ConvertBase64(args[0].String(), opts)
		if err != nil {
			return toJSON(map[string]any{"ok": false, "error": err.Error()})
		}
		return toJSON(map[string]any{"ok": true, "result": res})
	}))

	// 13. Graph / Doctor / Goals / Scaffold / Privacy / Embedded Assets / Runtime GC
	api.Set("buildKnowledgeGraph", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "{}"
		}
		var notes map[string]string
		_ = json.Unmarshal([]byte(args[0].String()), &notes)
		maxE := 120
		if len(args) >= 2 && args[1].Int() > 0 {
			maxE = args[1].Int()
		}
		return toJSON(graph.BuildKnowledgeGraph(notes, maxE))
	}))
	api.Set("runVaultDoctor", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return "{}"
		}
		var notes []doctor.NoteInput
		_ = json.Unmarshal([]byte(args[0].String()), &notes)
		return toJSON(doctor.RunHealthCheck(context.Background(), notes))
	}))
	api.Set("buildDailyNote", js.FuncOf(func(_ js.Value, args []js.Value) any {
		folder := "vault/日记"
		offset := 0
		if len(args) >= 1 && args[0].String() != "" {
			folder = args[0].String()
		}
		if len(args) >= 2 {
			offset = args[1].Int()
		}
		return toJSON(scaffold.BuildDailyNote(folder, offset, time.Now()))
	}))
	api.Set("renderYearGoal", js.FuncOf(func(_ js.Value, args []js.Value) any {
		year := time.Now().Year()
		if len(args) >= 1 && args[0].Int() > 0 {
			year = args[0].Int()
		}
		return goals.RenderYearGoal(year, time.Now())
	}))
	api.Set("togglePrivacyRule", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 3 {
			return "{}"
		}
		next, changed := privacy.ToggleGitignoreRule(args[0].String(), args[1].String(), args[2].Bool())
		return toJSON(map[string]any{"text": next, "changed": changed})
	}))
	api.Set("getEmbeddedAsset", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 1 {
			return ""
		}
		txt, _ := assets.ReadText(args[0].String())
		return txt
	}))
	api.Set("getMemStats", js.FuncOf(func(_ js.Value, _ []js.Value) any {
		return toJSON(runtimekit.MemStatsSnapshot())
	}))
	api.Set("releaseMemory", js.FuncOf(func(_ js.Value, _ []js.Value) any {
		return toJSON(runtimekit.ForceReleaseMemory())
	}))

	// 14. VaultCrypto AES-256-GCM 双向互通加解密
	api.Set("encryptMarkdown", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return `{"ok":false,"error":"missing args"}`
		}
		out, err := vaultcrypto.EncryptMarkdown(args[0].String(), args[1].String(), vaultcrypto.DefaultIterations)
		if err != nil {
			return toJSON(map[string]any{"ok": false, "error": err.Error()})
		}
		return toJSON(map[string]any{"ok": true, "text": out})
	}))
	api.Set("decryptMarkdown", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) < 2 {
			return `{"ok":false,"error":"missing args"}`
		}
		out, err := vaultcrypto.DecryptMarkdown(args[0].String(), args[1].String())
		if err != nil {
			return toJSON(map[string]any{"ok": false, "error": err.Error()})
		}
		return toJSON(map[string]any{"ok": true, "text": out})
	}))

	js.Global().Set("owbGo", api)
	select {}
}
