import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../../test/heart-setup";

afterEach(stopHeart);

const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
const judgement = (answer: Record<string, unknown>) =>
  `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({ answers: [{ id: "q", ...answer }] })}\n\`\`\``;
const grantIt = {
  verdict: "decide",
  choice: "Grant",
  rationale: "the card cannot pass without it",
  confidence: "high",
  reversalCost: "low",
  door: "two-way",
};
const SAME_PROMPT = "Finish with the boros-report block as described in your instructions.";

/**
 * APP-1 (scope src/**) sends `ask` as its first report, then finishes. The judge answers with `judge`; the fang
 * writes `writes` on its first turn.
 */
function asking(
  ask: Record<string, unknown>,
  opts: { judge?: () => string; writes?: Record<string, string> } = {},
) {
  const heard: string[] = [];
  const judgeHeard: string[] = [];
  const t = setup({
    respond: (o, text) => {
      if (o.level === "planner")
        return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
      if (isJudge(o)) {
        judgeHeard.push(text);
        return opts.judge?.() ?? "No verdict.";
      }
      if (o.level === "investigator") return approve;
      heard.push(text);
      return heard.length === 1
        ? report("needs_decision", { lessons: [], question: "May I add them?", ...ask })
        : report("done", { lessons: [] });
    },
    writes: { "src/a.ts": "a\n", ...opts.writes },
  });
  return { ...t, heard, judgeHeard };
}

describe("a fang's scope request is always answered (boros#1452)", () => {
  it("grants a request of more than 10 free paths instead of sending the same prompt back", async () => {
    const paths = Array.from({ length: 12 }, (_, i) => `lib/f${i}.ts`);
    const t = asking(
      { scope: paths },
      { writes: Object.fromEntries(paths.map((p) => [p, "export const x = 1;\n"])) },
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).not.toContain(SAME_PROMPT);
    expect(t.heard[1]).toContain("now also includes: lib/f0.ts");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", ...paths]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("tells the fang why its report was not read instead of sending the same prompt back", async () => {
    const t = asking({ scope: "lib/retry.ts" });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).not.toContain(SAME_PROMPT);
    expect(t.heard[1]).toContain("Your report was not read");
    expect(t.heard[1]).toContain("scope");
  });

  it("refuses with a reason a scope request that names no path", async () => {
    const t = asking({ scope: [1, 2] });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).toContain("Your scope request names no path");
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("card.needs_decision");
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("refuses a request the judge denies, with the judge's reason sent to the fang", async () => {
    const t = asking(
      { scope: ["package.json"] },
      { judge: () => judgement({ verdict: "deny", why: "not needed" }) },
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).toContain("not needed");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
  });

  it("splits a request the judge leaves to a follow-up card, telling the fang to report it as a finding", async () => {
    const t = asking(
      { scope: ["package.json"] },
      { judge: () => judgement({ ...grantIt, choice: "Leave it to a follow-up card" }) },
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).toContain("left this change to a follow-up card");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
  });
});

describe("a scope request while the spend alarm pauses background sessions (boros#1452)", () => {
  const pauseJudges = (t: ReturnType<typeof asking>) =>
    t.heart.sessions.limiter.pause({
      since: new Date().toISOString(),
      until: new Date(Date.now() + 3_600_000).toISOString(),
      reason: "Spend alarm: test.",
      kept: () => false,
      mayHold: (kind) => kind === "judge",
      holds: (start) => start.kind === "judge",
    });

  it("waits while the pause holds the judge, then decides it once the pause lifts and tells the fang", async () => {
    const t = asking(
      { scope: ["package.json"] },
      { judge: () => judgement(grantIt), writes: { "package.json": "{}\n" } },
    );
    pauseJudges(t);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.sessions.list("app").some((s) => s.kind === "judge"));
    // Held: the judge has not run, and the fang has no answer yet.
    await new Promise((r) => setTimeout(r, 300));
    expect(t.judgeHeard).toEqual([]);
    expect(t.heard).toHaveLength(1);
    t.heart.sessions.limiter.lift();
    await until(() => t.heard.length >= 2);
    expect(t.heard[1]).toContain("decided once the pause lifted");
    expect(t.heard[1]).toContain("judge granted it");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "package.json"]);
  });

  it("decides it during a pause that lets the card's judge through, and tells the fang so", async () => {
    const t = asking(
      { scope: ["package.json"] },
      { judge: () => judgement(grantIt), writes: { "package.json": "{}\n" } },
    );
    t.heart.sessions.limiter.pause({
      since: new Date().toISOString(),
      until: new Date(Date.now() + 3_600_000).toISOString(),
      reason: "Spend alarm: test.",
      kept: () => false,
      mayHold: () => false,
      holds: () => false,
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heard.length >= 2);
    expect(t.heard[1]).toContain("still decided during the pause");
    expect(t.heard[1]).toContain("judge granted it");
    t.heart.sessions.limiter.lift();
    await t.heart.idle();
  });
});

describe("a card's own changelog fragment (boros#1452)", () => {
  function writing(file: string) {
    return setup({
      respond: (o) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        return o.level === "investigator" ? approve : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n", [file]: "### Fixed\n\n- something\n" },
    });
  }

  it("never stops the card out of scope for writing its own fragment, unlisted", async () => {
    const t = writing("brain/changelog.d/APP-1.md");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("still stops the card out of scope for another card's fragment", async () => {
    const t = writing("brain/changelog.d/APP-2.md");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(
      t.backend.comments.some((c) =>
        c.body.includes("Changed files outside the write scope: brain/changelog.d/APP-2.md"),
      ),
    ).toBe(true);
  });
});
