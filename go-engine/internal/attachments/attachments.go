package attachments

import (
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type AttachmentStat struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

type AuditReport struct {
	TotalAttachments int              `json:"totalAttachments"`
	Orphans          []string         `json:"orphans"`
	BrokenLinks      []string         `json:"brokenLinks"`
	Largest          []AttachmentStat `json:"largest,omitempty"`
}

type OrganizeAction struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type ConvertPair struct {
	Original string `json:"original"`
	Modern   string `json:"modern"`
}

var (
	wikiEmbedRe = regexp.MustCompile(`!\[\[([^\]|#]+)`)
	mdImgRe     = regexp.MustCompile(`!\[[^\]]*\]\(([^)]+)\)`)
)

// AuditAttachments 扫描孤儿附件、坏引用与体积排行榜。
func AuditAttachments(attachmentPaths []string, markdownBodies map[string]string) AuditReport {
	exists := make(map[string]bool, len(attachmentPaths)*2)
	referenced := make(map[string]bool)
	for _, p := range attachmentPaths {
		norm := filepath.ToSlash(p)
		exists[norm] = true
		exists[filepath.Base(norm)] = true
	}

	var broken []string
	brokenSeen := make(map[string]bool)
	for _, body := range markdownBodies {
		for _, m := range wikiEmbedRe.FindAllStringSubmatch(body, -1) {
			ref := strings.TrimSpace(m[1])
			if ref == "" || strings.HasSuffix(strings.ToLower(ref), ".md") {
				continue
			}
			if exists[ref] || exists[filepath.Base(ref)] {
				referenced[ref] = true
				referenced[filepath.Base(ref)] = true
			} else if !brokenSeen[ref] {
				brokenSeen[ref] = true
				broken = append(broken, ref)
			}
		}
		for _, m := range mdImgRe.FindAllStringSubmatch(body, -1) {
			ref := strings.TrimSpace(m[1])
			if ref == "" || strings.HasPrefix(ref, "http://") || strings.HasPrefix(ref, "https://") || strings.HasPrefix(ref, "data:") {
				continue
			}
			if exists[ref] || exists[filepath.Base(ref)] {
				referenced[ref] = true
				referenced[filepath.Base(ref)] = true
			} else if !brokenSeen[ref] {
				brokenSeen[ref] = true
				broken = append(broken, ref)
			}
		}
	}

	var orphans []string
	for _, p := range attachmentPaths {
		norm := filepath.ToSlash(p)
		if !referenced[norm] && !referenced[filepath.Base(norm)] {
			orphans = append(orphans, norm)
		}
	}
	return AuditReport{
		TotalAttachments: len(attachmentPaths),
		Orphans:          orphans,
		BrokenLinks:      broken,
	}
}

// TopBySize 返回体积最大的前 topN 个附件。
func TopBySize(items []AttachmentStat, topN int) []AttachmentStat {
	if topN <= 0 {
		topN = 20
	}
	out := append([]AttachmentStat(nil), items...)
	sort.Slice(out, func(i, j int) bool { return out[i].Size > out[j].Size })
	if len(out) > topN {
		out = out[:topN]
	}
	return out
}

// PlanOrganize 规划将散落附件归档至目标目录（默认 assets/），跳过已在目标目录或存档目录的附件。
func PlanOrganize(attachmentPaths []string, targetDir string) []OrganizeAction {
	dir := strings.Trim(filepath.ToSlash(targetDir), "/")
	if dir == "" {
		dir = "assets"
	}
	var actions []OrganizeAction
	used := make(map[string]bool, len(attachmentPaths))
	for _, raw := range attachmentPaths {
		used[filepath.ToSlash(raw)] = true
	}
	for _, raw := range attachmentPaths {
		norm := filepath.ToSlash(raw)
		if strings.HasPrefix(norm, dir+"/") || strings.HasPrefix(norm, "4-存档/") {
			continue
		}
		base := filepath.Base(norm)
		dest := dir + "/" + base
		if used[dest] {
			ext := filepath.Ext(base)
			stem := strings.TrimSuffix(base, ext)
			dest = dir + "/" + stem + "_moved" + ext
		}
		used[dest] = true
		actions = append(actions, OrganizeAction{From: norm, To: dest})
	}
	return actions
}

// FindConvertPairs 扫描同目录下同基名的旧图（png/jpg/jpeg）与新格式（avif/webp）转码残留对。
func FindConvertPairs(attachmentPaths []string) []ConvertPair {
	byStem := make(map[string]map[string]string)
	for _, raw := range attachmentPaths {
		norm := filepath.ToSlash(raw)
		ext := strings.ToLower(filepath.Ext(norm))
		stem := strings.TrimSuffix(norm, filepath.Ext(norm))
		if byStem[stem] == nil {
			byStem[stem] = make(map[string]string)
		}
		byStem[stem][ext] = norm
	}

	var pairs []ConvertPair
	for _, exts := range byStem {
		modern := exts[".avif"]
		if modern == "" {
			modern = exts[".webp"]
		}
		if modern == "" {
			continue
		}
		for _, oldExt := range []string{".png", ".jpg", ".jpeg", ".bmp"} {
			if orig, ok := exts[oldExt]; ok {
				pairs = append(pairs, ConvertPair{Original: orig, Modern: modern})
			}
		}
	}
	sort.Slice(pairs, func(i, j int) bool { return pairs[i].Original < pairs[j].Original })
	return pairs
}
