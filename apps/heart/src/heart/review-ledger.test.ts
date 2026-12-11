import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { ReviewLedger } from "../pipeline/review";

afterEach(stopHeart);

const verdict = (findings: unknown[], previous: unknown[] = []) =>
  `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings, previous })}\n\`\`\``;
const finding = (summary: string, extra: Record<string, unknown> = {}) => ({
  severity: "blocking",
  file: "src/a.ts",
  line: 1,
  summary,
  evidence: "1: a",
  ...extra,
});

/** APP-1 bitten, its reviews answering `reviews` in turn (then approving); the fang answers fixes with `fix`. */
async function reviewed(reviews: string[], fix = report("done", { lessons: [] })) {
  const reviewers: string[] = [];
  const fixes: string[] = [];
  const t = setup({
    respond: (opts, text) => {
      if (opts.level === "investigator") {
        // The verifier's answer cannot be read: every finding goes on (ADR 0048).
        if (text.startsWith("Verify the findings")) return "ok";
        reviewers.push(opts.instructions);
        return reviews[reviewers.length - 1] ?? approve;
      }
      if (!text.includes("The review requested changes")) return report("done", { lessons: [] });
      fixes.push(text);
      return fix;
    },
    writes: { "src/a.ts": "a\n" },
  });
  // Two rounds of changes and the approving one.
  t.settings.update({ quality: { maxReviewRounds: 3 } });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-10T00:00:00Z", status: "ready" }),
  );
  await t.heart.command("app", "bite", "APP-1");
  await t.heart.idle();
  const tracked = () => new ReviewLedger(t.db).list({ project: "app", card: "APP-1", pr: 1 });
  return { ...t, reviewers, fixes, tracked, status: () => t.backend.cards.get("app/APP-1")?.status };
}

describe("review findings over two rounds (HEART-103)", () => {
  it("posts one review per round on the finding's line and tells the next reviewer the earlier findings", async () => {
    const t = await reviewed([
      verdict([finding("drops a card"), finding("loses the order")]),
      verdict(
        [],
        [
          { finding: 1, state: "resolved" },
          { finding: 2, state: "open" },
        ],
      ),
    ]);
    expect(t.status()).toBe("done");
    expect(t.reviewers).toHaveLength(3);
    expect(t.reviewers[1]).toContain("## Findings of earlier review rounds");
    expect(t.reviewers[1]).toContain("- F1 (open) src/a.ts:1: drops a card");
    expect(t.reviewers[2]).toContain("- F1 (resolved)");
    expect(t.fixes[0]).toContain("1. src/a.ts:1: drops a card [F1]");
    expect(t.fixes[1]).toContain("1. src/a.ts:1: loses the order [F2]");
    expect(t.fixes[1]).not.toContain("drops a card");
    expect(t.backend.prComments).toHaveLength(3);
    expect(t.backend.prComments[0]?.comments?.map((c) => [c.path, c.line])).toEqual([
      ["src/a.ts", 1],
      ["src/a.ts", 1],
    ]);
    expect(t.backend.prComments[1]?.body).toContain("#### Resolved since the last round");
    expect(t.tracked().map((f) => f.state)).toEqual(["resolved", "resolved"]);
  });

  it("does not send a resolved finding back when the next review repeats it", async () => {
    const t = await reviewed([
      verdict([finding("drops a card"), finding("loses the order")]),
      verdict([finding("loses the order", { previous: 2 })], [{ finding: 1, state: "resolved" }]),
      verdict([finding("drops a card")], [{ finding: 2, state: "resolved" }]),
    ]);
    expect(t.fixes).toHaveLength(2);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments[2]?.body).toContain("Not raised again: already resolved");
    expect(t.tracked().map((f) => f.state)).toEqual(["resolved", "resolved"]);
  });

  it("records the fang's dispute for the next reviewer to decide", async () => {
    const dispute = report("done", {
      lessons: [],
      disputes: [{ finding: "F1", why: "criterion 1 asks it" }],
    });
    const t = await reviewed([verdict([finding("drops a card")])], dispute);
    expect(t.reviewers[1]).toContain("- F1 (disputed) src/a.ts:1: drops a card");
    expect(t.reviewers[1]).toContain("disputed because: criterion 1 asks it");
    expect(t.status()).toBe("done");
  });
});
