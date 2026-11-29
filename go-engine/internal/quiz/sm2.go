package quiz

import (
	"math"
	"strings"
)

// CardState 表示单张闪卡的 4 级 SM-2 记忆状态（grade: 0=Again, 1=Hard, 2=Good, 3=Easy）。
type CardState struct {
	Reps     int     `json:"reps"`
	Interval int     `json:"interval"` // 天
	Ease     float64 `json:"ease"`
}

type Flashcard struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

// NextSM2 根据 4 级评分计算下一次复习间隔与难度因子。
func NextSM2(prev CardState, grade int) CardState {
	ease := prev.Ease
	if ease < 1.3 {
		ease = 2.5
	}
	if grade <= 0 {
		return CardState{Reps: 0, Interval: 1, Ease: math.Max(1.3, ease-0.2)}
	}
	reps := prev.Reps + 1
	var interval int
	switch {
	case reps == 1:
		interval = 1
	case reps == 2:
		interval = 6
	default:
		interval = int(math.Round(float64(prev.Interval) * ease))
		if interval < 1 {
			interval = 1
		}
	}
	switch grade {
	case 1: // Hard
		interval = maxInt(1, int(math.Round(float64(interval)*0.8)))
		ease = math.Max(1.3, ease-0.15)
	case 3: // Easy
		interval = int(math.Round(float64(interval) * 1.3))
		ease += 0.15
	}
	return CardState{Reps: reps, Interval: interval, Ease: math.Round(ease*100) / 100}
}

// ParseInlineFlashcards 解析单行 `问题 :: 答案` 闪卡。
func ParseInlineFlashcards(markdown string) []Flashcard {
	var cards []Flashcard
	inFence := false
	for _, raw := range strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n") {
		trim := strings.TrimSpace(raw)
		if strings.HasPrefix(trim, "```") {
			inFence = !inFence
			continue
		}
		if inFence || trim == "" {
			continue
		}
		if idx := strings.Index(trim, "::"); idx > 0 {
			q := strings.TrimSpace(trim[:idx])
			a := strings.TrimSpace(trim[idx+2:])
			if q != "" && a != "" {
				cards = append(cards, Flashcard{Question: q, Answer: a})
			}
		}
	}
	return cards
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
