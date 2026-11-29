package gitops

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
)

type Status struct {
	Branch string   `json:"branch"`
	Files  []string `json:"files"`
	Clean  bool     `json:"clean"`
}

func runGit(ctx context.Context, dir, bin string, args ...string) (string, error) {
	if bin == "" {
		bin = "git"
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("git %s failed: %s (%w)", strings.Join(args, " "), strings.TrimSpace(stderr.String()), err)
	}
	return strings.TrimSpace(stdout.String()), nil
}

// GetStatus 安全调用 git status --porcelain=v1 -b（无 shell 注入）。
func GetStatus(ctx context.Context, dir, bin string) (*Status, error) {
	out, err := runGit(ctx, dir, bin, "status", "--porcelain=v1", "-b")
	if err != nil {
		return nil, err
	}
	st := &Status{Branch: "main"}
	for i, line := range strings.Split(out, "\n") {
		if i == 0 && strings.HasPrefix(line, "## ") {
			b := strings.TrimPrefix(line, "## ")
			if idx := strings.Index(b, "..."); idx > 0 {
				b = b[:idx]
			}
			st.Branch = strings.TrimSpace(b)
			continue
		}
		if strings.TrimSpace(line) != "" {
			st.Files = append(st.Files, line)
		}
	}
	st.Clean = len(st.Files) == 0
	return st, nil
}

// QuickSync 执行 git add -A && git commit && git pull --rebase && git push。
func QuickSync(ctx context.Context, dir, bin, commitMsg string) (string, error) {
	st, err := GetStatus(ctx, dir, bin)
	if err != nil {
		return "", err
	}
	if !st.Clean {
		if _, err := runGit(ctx, dir, bin, "add", "-A"); err != nil {
			return "", err
		}
		if commitMsg == "" {
			commitMsg = "vault backup"
		}
		if _, err := runGit(ctx, dir, bin, "commit", "-m", commitMsg); err != nil {
			return "", err
		}
	}
	if _, err := runGit(ctx, dir, bin, "pull", "--rebase"); err != nil {
		return "", err
	}
	if _, err := runGit(ctx, dir, bin, "push"); err != nil {
		return "", err
	}
	return "synced", nil
}
