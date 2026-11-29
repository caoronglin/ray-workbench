package privacy

import (
	"strings"
)

// ToggleGitignoreRule 原子增删 .gitignore 中的隐私目录忽略规则。
func ToggleGitignoreRule(gitignoreContent, privacyFolder string, hide bool) (string, bool) {
	rule := strings.Trim(strings.TrimSpace(privacyFolder), "/") + "/"
	if rule == "/" {
		return gitignoreContent, false
	}
	lines := strings.Split(strings.ReplaceAll(gitignoreContent, "\r\n", "\n"), "\n")
	var out []string
	found := false
	for _, l := range lines {
		if strings.TrimSpace(l) == rule {
			found = true
			if !hide {
				continue
			}
		}
		out = append(out, l)
	}
	if hide && !found {
		out = append(out, rule)
	}
	next := strings.TrimRight(strings.Join(out, "\n"), "\n") + "\n"
	return next, next != gitignoreContent
}
