import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");

/** A heart whose fang reports `findings` and whose judge answers every triage question with `judgeChoice`. */
function sweepSetup(findings: unknown[], judgeChoice: "card" | "sweep" | null = null) {
  return setup({
    respond: (opts, text) => {
      if (opts.level === "planner")
        return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
      if (isJudge(opts)) {
        if (!judgeChoice) return "No verdict.";
        const ids = [...text.matchAll(/### Question (\S+)/g)].map((m) => m[1]);
        const answers = ids.map((id) => ({
          id,
          verdict: "decide",
          choice: judgeChoice,
          rationale: `the judge chose ${judgeChoice} for ${id}`,
          confidence: "high",
          reversalCost: "low",
          door: "two-way",
        }));
        return `\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;
      }
      if (opts.level === "investigator") return approve;
      return report("done", { lessons: [], findings });
    },
    writes: { "src/a.ts": "a\n" },
  });
}

const fixCards = (t: ReturnType<typeof sweepSetup>) =>
  [...t.backend.cards.keys()].filter((k) => k.includes("FIX"));

describe("small findings go to the sweep ledger (HEART-108)", () => {
  it("records a documentation finding in the ledger instead of a card", async () => {
    const t = sweepSetup([{ title: "Stale flag", path: "docs/ops.md", detail: "docs/ops.md names --old" }]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(fixCards(t)).toEqual([]);
    expect(t.heart.sweep.open("app")).toMatchObject([
      { card: "APP-1", path: "docs/ops.md", kind: "docs", decidedBy: "rule" },
    ]);
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("Recorded in the sweep ledger")),
    ).toBe(true);
  });

  it("still files a bug as a card", async () => {
    const t = sweepSetup([
      { title: "Retry never ends", path: "lib/retry.ts", detail: "the loop never exits", kind: "bug" },
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
    expect(t.heart.sweep.open("app")).toEqual([]);
  });

  it("records the judge's reason for a finding no rule settles", async () => {
    const t = sweepSetup(
      [{ title: "Odd name", path: "lib/x.ts", detail: "a variable is misnamed" }],
      "sweep",
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(fixCards(t)).toEqual([]);
    expect(t.heart.sweep.open("app")).toMatchObject([
      { path: "lib/x.ts", decidedBy: "judge", reason: "the judge chose sweep for finding-1" },
    ]);
  });

  it("files a card when the judge gives no verdict", async () => {
    const t = sweepSetup([{ title: "Odd name", path: "lib/x.ts", detail: "a variable is misnamed" }]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
  });
});
