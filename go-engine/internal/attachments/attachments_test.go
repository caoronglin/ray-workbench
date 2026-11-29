package attachments

import "testing"

func TestAuditPlanAndPairs(t *testing.T) {
	rep := AuditAttachments([]string{"assets/used.png", "assets/orphan.png"}, map[string]string{
		"a.md": "![[used.png]] and ![[missing.png]]",
	})
	if len(rep.Orphans) != 1 || rep.Orphans[0] != "assets/orphan.png" {
		t.Fatalf("unexpected orphans: %+v", rep.Orphans)
	}
	if len(rep.BrokenLinks) != 1 || rep.BrokenLinks[0] != "missing.png" {
		t.Fatalf("unexpected broken links: %+v", rep.BrokenLinks)
	}

	plan := PlanOrganize([]string{"loose.png", "assets/ok.png"}, "assets")
	if len(plan) != 1 || plan[0].From != "loose.png" || plan[0].To != "assets/loose.png" {
		t.Fatalf("unexpected organize plan: %+v", plan)
	}

	pairs := FindConvertPairs([]string{"assets/a.png", "assets/a.avif", "assets/b.jpg"})
	if len(pairs) != 1 || pairs[0].Original != "assets/a.png" || pairs[0].Modern != "assets/a.avif" {
		t.Fatalf("unexpected convert pairs: %+v", pairs)
	}
}
