package quiz

import "testing"

func TestSM2AndFlashcards(t *testing.T) {
	st := NextSM2(CardState{}, 2)
	if st.Reps != 1 || st.Interval != 1 {
		t.Fatalf("unexpected first good: %+v", st)
	}
	st2 := NextSM2(st, 3)
	if st2.Reps != 2 || st2.Interval <= 6 {
		t.Fatalf("expected easy bonus > 6, got %+v", st2)
	}
	cards := ParseInlineFlashcards("什么是 RRF :: Reciprocal Rank Fusion\n```\nignored :: code\n```")
	if len(cards) != 1 || cards[0].Question != "什么是 RRF" {
		t.Fatalf("unexpected cards: %+v", cards)
	}
}
