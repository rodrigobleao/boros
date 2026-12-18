import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { ReviewLedger } from "../pipeline/review";
import { SweepLedger } from "../sweep/ledger";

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

/**
 * APP-1 bitten with `rounds` review rounds allowed (the default 2 when absent): its reviews answer `reviews` in turn
 * (then approve), and each fix turn rewrites src/a.ts with the next of `fixedCode`, so earlier anchors change.
 * `before` prepares the heart before the bite.
 */
async function converging(
  reviews: string[],
  fixedCode: string[],
  rounds?: number,
  before?: (t: ReturnType<typeof setup>) => Promise<void> | void,
) {
  const reviewers: string[] = [];
  const fixes: string[] = [];
  const t = setup({
    respond: (opts, text) => {
      if (opts.level === "investigator") {
        if (text.startsWith("Verify the findings")) return "ok";
        reviewers.push(opts.instructions);
        return reviews[reviewers.length - 1] ?? approve;
      }
      if (!text.includes("The review requested changes")) return report("done", { lessons: [] });
      mkdirSync(join(opts.cwd, "src"), { recursive: true });
      writeFileSync(join(opts.cwd, "src/a.ts"), fixedCode[fixes.length] ?? "fixed\n");
      fixes.push(text);
      return report("done", { lessons: [] });
    },
    writes: { "src/a.ts": "const cards = all.filter((c) => c.ok);\nexport { cards };\n" },
  });
  if (rounds !== undefined) t.settings.update({ quality: { maxReviewRounds: rounds } });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-10T00:00:00Z", status: "ready" }),
  );
  await before?.(t);
  await t.heart.command("app", "bite", "APP-1");
  await t.heart.idle();
  const tracked = () => new ReviewLedger(t.db).list({ project: "app", card: "APP-1", pr: 1 });
  const swept = () => new SweepLedger(t.db).unfinished("app");
  return { ...t, reviewers, fixes, tracked, swept, status: () => t.backend.cards.get("app/APP-1")?.status };
}

const FILTER = "1: const cards = all.filter((c) => c.ok);";
const classed = (cls: string, summary: string, extra: Record<string, unknown> = {}) =>
  finding(summary, { class: cls, ...extra });

describe("review rounds converge (boros#1279)", () => {
  it("marks a finding fixed under its own number when the code it quoted is gone", async () => {
    const t = await converging(
      [
        verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]),
        // Round 2 says nothing of F1 and raises an independent problem of the fix.
        verdict([
          classed("correctness", "exports nothing for the board", { line: 2, evidence: "2: export {};" }),
        ]),
      ],
      [
        // The first fix keeps cancelled cards (F1's claim no longer holds) and drops the export.
        "const cards = all.filter((c) => c.ok || c.cancelled);\nexport {};\n",
        "const cards = all.filter((c) => c.ok || c.cancelled);\nexport { cards };\n",
      ],
      3,
    );
    expect(t.status()).toBe("done");
    expect(t.tracked().map((f) => [f.id, f.state, f.updatedRound])).toEqual([
      [1, "resolved", 2],
      [2, "resolved", 3],
    ]);
    expect(t.backend.prComments[1]?.body).toContain(
      "#### Resolved since the last round\n\n- src/a.ts:1: drops cancelled cards [F1]",
    );
    expect(t.fixes[1]).not.toContain("drops cancelled cards");
  });

  it("approves when round 2 raises only a nit and a refactor, and files them in the sweep ledger for the card", async () => {
    const t = await converging(
      [
        verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]),
        verdict(
          [
            { severity: "nit", file: "src/a.ts", line: 1, summary: "name `all` better" },
            classed("refactor", "extract the filter into a helper", { file: "src/b.ts", evidence: "3: x" }),
          ],
          [{ finding: 1, state: "resolved" }],
        ),
      ],
      ["const cards = all;\n"],
    );
    expect(t.status()).toBe("done");
    expect(t.fixes).toHaveLength(1);
    expect(t.swept().map((i) => [i.card, i.path, i.title])).toEqual([
      ["APP-1", "src/a.ts", "name `all` better"],
      ["APP-1", "src/b.ts", "extract the filter into a helper"],
    ]);
    expect(t.tracked().map((f) => [f.id, f.state, f.why])).toEqual([
      [1, "resolved", undefined],
      [2, "deferred", `filed as sweep item #${t.swept()[0]?.id}`],
      [3, "deferred", `filed as sweep item #${t.swept()[1]?.id}`],
    ]);
  });

  it("still requests changes when round 2 raises a new correctness, security or acceptance finding", async () => {
    const t = await converging(
      [
        verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]),
        verdict(
          [
            classed("correctness", "throws on an empty list", {
              file: "src/b.ts",
              evidence: "2: list[0].id",
            }),
            classed("security", "logs the token", { file: "src/c.ts", evidence: "4: log(token)" }),
            classed("acceptance", "criterion 2 has no test", { file: "src/d.ts", evidence: "9: it.todo" }),
            classed("docs", "settings.md still describes the old flow", {
              file: "docs/s.md",
              evidence: "3: old",
            }),
          ],
          [{ finding: 1, state: "resolved" }],
        ),
      ],
      ["const cards = all;\n"],
      3,
    );
    expect(t.fixes).toHaveLength(2);
    expect(t.fixes[1]).toContain("src/b.ts:1: throws on an empty list [F2] (correctness)");
    expect(t.fixes[1]).toContain("src/c.ts:1: logs the token [F3] (security)");
    expect(t.fixes[1]).toContain("src/d.ts:1: criterion 2 has no test [F4] (acceptance)");
    expect(t.fixes[1]).toContain("docs/s.md:1: settings.md still describes the old flow [F5] (docs)");
    expect(t.swept()).toEqual([]);
    expect(t.status()).toBe("done");
  });

  it("matches a finding reworded between rounds by its file and anchor, never as a new one", async () => {
    const t = await converging(
      [
        verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]),
        verdict([
          classed("style", "the filter loses every card that is not ok", { line: 2, evidence: FILTER }),
        ]),
      ],
      // The fix leaves the quoted line where it was.
      ["const cards = all.filter((c) => c.ok);\nexport { cards };\n"],
      3,
    );
    expect(t.fixes).toHaveLength(2);
    expect(t.fixes[1]).toContain("the filter loses every card that is not ok [F1]");
    expect(t.tracked().map((f) => f.id)).toEqual([1]);
    expect(t.swept()).toEqual([]);
  });

  const refactorRound = (file = "src/b.ts") =>
    verdict(
      [classed("refactor", "extract the filter into a helper", { file, evidence: "3: x" })],
      [{ finding: 1, state: "resolved" }],
    );

  it("does not defer a finding it cannot file: with the sweep ledger off, it still blocks", async () => {
    const t = await converging(
      [verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]), refactorRound()],
      ["const cards = all;\n"],
      3,
      (h) => {
        h.settings.update({ sweep: { enabled: false } });
      },
    );
    expect(t.fixes).toHaveLength(2);
    expect(t.fixes[1]).toContain("extract the filter into a helper [F2] (refactor)");
    expect(t.swept()).toEqual([]);
    expect(t.status()).toBe("done");
  });

  it("never records a reviewer's glob as a sweep item's path", async () => {
    const t = await converging(
      [
        verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]),
        refactorRound("src/**"),
      ],
      ["const cards = all;\n"],
      3,
    );
    expect(t.swept()).toEqual([]);
    expect(t.fixes[1]).toContain("extract the filter into a helper [F2] (refactor)");
  });

  it("joins an unfinished sweep item that already records the finding", async () => {
    const t = await converging(
      [verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]), refactorRound()],
      ["const cards = all;\n"],
      undefined,
      (h) => {
        new SweepLedger(h.db).add(
          "app",
          "APP-9",
          {
            title: "Extract the filter into a helper.",
            path: "src/b.ts",
            detail: "found before",
            kind: "cleanup",
          },
          { route: "sweep", decidedBy: "rule", reason: "a cleanup", kind: "cleanup" },
        );
      },
    );
    expect(t.status()).toBe("done");
    expect(t.swept()).toHaveLength(1);
    expect(t.swept()[0]?.detail).toContain("Also found by review round 2 of APP-1 (refactor)");
    expect(t.tracked()[1]).toMatchObject({
      state: "deferred",
      why: `joined sweep item #${t.swept()[0]?.id}`,
    });
  });

  it("comments on an open card that already tracks the finding instead of filing it again", async () => {
    const t = await converging(
      [verdict([classed("correctness", "drops cancelled cards", { evidence: FILTER })]), refactorRound()],
      ["const cards = all;\n"],
      undefined,
      async (h) => {
        await h.backend.createCard(
          h.heart.projects.get("app"),
          Card.parse({
            ...newCard("APP-9", { title: "Extract the filter into a helper", writeScope: ["src/b.ts"] }),
            project: "app",
            createdAt: "2026-12-10T00:00:00Z",
            status: "backlog",
          }),
        );
      },
    );
    expect(t.status()).toBe("done");
    expect(t.swept()).toEqual([]);
    expect(
      t.backend.comments.some((c) => c.card === "APP-9" && c.body.includes("review round 2 of APP-1")),
    ).toBe(true);
    expect(t.tracked()[1]).toMatchObject({ state: "deferred", why: "joined APP-9" });
  });
});

/**
 * The rounds of boros#1256 and boros#1243 replayed (5, 4 then 3 findings): each round fixed what it was sent and the
 * next one raised new, smaller findings, until review_exhausted.
 */
describe("the boros#1256 and boros#1243 review rounds replayed (boros#1279)", () => {
  const firstRound = verdict([
    classed("correctness", "a role with no AI shows no hint", { evidence: FILTER }),
    classed("acceptance", "criterion 2 has no lib test", { file: "src/b.ts", evidence: "1: it.todo" }),
    classed("correctness", "unknown quota reads 0%", { file: "src/c.ts", evidence: "5: pct ?? 0" }),
    classed("docs", "settings.md still describes the old page", { file: "docs/s.md", evidence: "3: old" }),
    classed("style", "magic number for the breakpoint", { file: "src/d.ts", evidence: "8: 640" }),
  ]);
  const allResolved = [1, 2, 3, 4, 5].map((finding) => ({ finding, state: "resolved" }));

  it("boros#1256 converges in the default two rounds", async () => {
    const t = await converging(
      [
        firstRound,
        verdict(
          [
            classed("style", "the overview sentence is long", { file: "docs/s.md", evidence: "4: long" }),
            classed("tests", "no test for a third fallback", { file: "src/b.ts", evidence: "7: two" }),
            classed("style", "prefer a const for the label", { file: "src/c.ts", evidence: "2: let" }),
            classed("refactor", "split the card component", { file: "src/e.ts", evidence: "1: big" }),
          ],
          allResolved,
        ),
        verdict([classed("style", "a", { file: "src/f.ts" }), classed("style", "b", { file: "src/g.ts" })]),
      ],
      ["const cards = all;\n"],
    );
    expect(t.status()).toBe("done");
    expect(t.reviewers).toHaveLength(2);
    expect(t.swept()).toHaveLength(4);
  });

  it("boros#1243 converges within three rounds while an old finding is still open", async () => {
    const t = await converging(
      [
        firstRound,
        verdict(
          [
            // F1 reworded on the same anchor: still the same finding, still open.
            classed("correctness", "the empty role hint is missing", { line: 2, evidence: FILTER }),
            classed("style", "rename the hook", { file: "src/b.ts", evidence: "9: useX" }),
            classed("style", "typo in settings.md", { file: "docs/s.md", evidence: "6: teh" }),
            { severity: "nit", file: "src/c.ts", line: 2, summary: "trailing comma" },
          ],
          [2, 3, 4, 5].map((finding) => ({ finding, state: "resolved" })),
        ),
        verdict(
          [
            classed("refactor", "inline the helper", { file: "src/c.ts", evidence: "3: help()" }),
            classed("tests", "one more edge case", { file: "src/b.ts", evidence: "12: case" }),
            { severity: "nit", file: "src/d.ts", line: 1, summary: "comment wording" },
          ],
          [{ finding: 1, state: "resolved" }],
        ),
      ],
      ["const cards = all.filter((c) => c.ok);\n", "const cards = all;\n"],
      3,
    );
    expect(t.status()).toBe("done");
    expect(t.reviewers).toHaveLength(3);
    expect(t.fixes[1]).toContain("the empty role hint is missing [F1]");
    expect(t.swept()).toHaveLength(6);
  });
});
