import type { Card, Project, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import type { JudgeAnswer } from "../sessions/protocol";
import { SweepLedger } from "./ledger";
import { SweepService } from "./service";
import type { TriageJudge } from "./triage";

const settings: Settings["sweep"] = {
  enabled: true,
  docPatterns: ["docs/**"],
  judge: true,
  maxOpenItems: 50,
  maxDetailChars: 800,
  cardMinItems: 8,
  cardMaxAgeDays: 3,
  cardMaxItems: 10,
  judgeAfterFailures: 2,
  cardsPerDay: 1,
};

const project = { slug: "app", repos: [{ name: "app", path: "/repo" }] } as unknown as Project;
const finder = { id: "APP-1", repo: "app", version: "v0.2", status: "done" } as unknown as Card;

/** A judge that answers every question with `choice`, or gives no verdict when it is null. */
function judgeWith(choice: string | null): TriageJudge & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    judge: async (ask) => {
      asked.push(...ask.questions.map((q) => q.id));
      if (choice === null) return [];
      return ask.questions.map(
        (q): JudgeAnswer => ({
          id: q.id,
          verdict: "decide",
          choice,
          rationale: `the judge chose ${choice}`,
          confidence: "high",
          reversalCost: "low",
          door: "two-way",
        }),
      );
    },
  };
}

function setup(opts: { judge?: TriageJudge; now?: Date } = {}) {
  const db = new Db(":memory:");
  let now = opts.now ?? new Date("2026-12-11T12:00:00.000Z");
  const ledger = new SweepLedger(db, () => now);
  const created: Card[] = [];
  const comments: Array<{ card: string; body: string }> = [];
  const service = new SweepService({
    db,
    ledger,
    backend: {
      createCard: async (_p, card) => {
        created.push(card);
        return card;
      },
      comment: async (_p, card, body) => {
        comments.push({ card: card.id, body });
      },
    },
    cardIds: new CardIds(db),
    settings: () => settings,
    scope: () => ({ protected: [], projects: {} }),
    ...(opts.judge ? { judge: opts.judge } : {}),
    now: () => now,
    problem: (e) => {
      throw e;
    },
  });
  const add = (n: number, path = "docs/ops.md") => {
    for (let i = 0; i < n; i++)
      ledger.add(
        "app",
        "APP-1",
        { title: `Stale line ${i + 1}`, path, detail: `line ${i + 1} names --old` },
        { route: "sweep", decidedBy: "rule", reason: "docs", kind: "docs" },
      );
  };
  /** The board as the tick reads it: the finder and every card created, with their statuses. */
  const statuses = new Map<string, Card["status"]>();
  const cards = (): Card[] => [
    finder,
    ...created.map((c) => ({ ...c, status: statuses.get(c.id) ?? c.status })),
  ];
  return {
    db,
    ledger,
    service,
    created,
    comments,
    add,
    cards,
    setStatus: (id: string, status: Card["status"]) => statuses.set(id, status),
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const DAY = 24 * 60 * 60_000;

describe("sweep cards: triggers (HEART-125)", () => {
  it("creates one sweep card of the area's items once it has 8 open items", async () => {
    const t = setup();
    t.add(8);
    expect(await t.service.tick(project, t.cards())).toEqual(["SWEEP-1"]);
    expect(t.created).toHaveLength(1);
    expect(t.created[0]).toMatchObject({
      id: "SWEEP-1",
      repo: "app",
      type: "chore",
      status: "ready",
      version: "v0.2",
      writeScope: ["docs/ops.md"],
    });
    expect(t.created[0]?.acceptance).toHaveLength(8);
    expect(t.created[0]?.acceptance[0]).toContain("sweep #1");
    expect(t.ledger.ofCard("app", "SWEEP-1").map((i) => i.status)).toEqual(Array(8).fill("sweeping"));
    expect(t.ledger.open("app")).toEqual([]);
  });

  it("creates none with 7 young items", async () => {
    const t = setup();
    t.add(7);
    expect(await t.service.tick(project, t.cards())).toEqual([]);
  });

  it("creates one when the area's oldest item is 3 days old", async () => {
    const t = setup();
    t.add(2);
    t.later(3 * DAY);
    expect(await t.service.tick(project, t.cards())).toEqual(["SWEEP-1"]);
    expect(t.ledger.ofCard("app", "SWEEP-1")).toHaveLength(2);
  });

  it("takes at most 10 items", async () => {
    const t = setup();
    t.add(12);
    await t.service.tick(project, t.cards());
    expect(t.ledger.ofCard("app", "SWEEP-1").map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(t.ledger.open("app").map((i) => i.id)).toEqual([11, 12]);
  });

  it("never creates another while a sweep card of that area is open", async () => {
    const t = setup();
    t.add(8);
    await t.service.tick(project, t.cards());
    t.add(9);
    t.later(4 * DAY);
    expect(await t.service.tick(project, t.cards())).toEqual([]);
    t.setStatus("SWEEP-1", "blocked");
    expect(await t.service.tick(project, t.cards())).toEqual([]);
    t.setStatus("SWEEP-1", "done");
    expect(await t.service.tick(project, t.cards())).toEqual(["SWEEP-2"]);
  });

  it("creates one sweep card a day that covers every due area (boros#1703)", async () => {
    const t = setup();
    t.add(8, "docs/ops.md");
    t.add(8, "apps/ui/src/x.ts");
    expect(await t.service.tick(project, t.cards())).toEqual(["SWEEP-1"]);
    expect(t.created[0]?.writeScope).toEqual(["docs/ops.md", "apps/ui/src/x.ts"]);
    expect(t.created[0]?.title).toBe("Sweep docs, apps/ui: 10 small findings");
    // Both areas stay busy while it is open, and no second card comes the same day once it ended.
    t.add(8, "apps/ui/src/y.ts");
    expect(await t.service.tick(project, t.cards())).toEqual([]);
    t.setStatus("SWEEP-1", "done");
    expect(await t.service.tick(project, t.cards())).toEqual([]);
    t.later(DAY);
    expect(await t.service.tick(project, t.cards())).toEqual(["SWEEP-2"]);
  });
});

/** A sweep card holding items 1 to `n`. */
async function sweeping(n = 8, opts: { judge?: TriageJudge } = {}) {
  const t = setup(opts);
  t.add(n);
  // Old enough to be due however few items there are.
  t.later(3 * DAY);
  await t.service.tick(project, t.cards());
  const card = t.created[0] as Card;
  return { ...t, card };
}

describe("sweep cards: each item's outcome (HEART-125)", () => {
  it("records a done item with its commit, and closes it when the card merges", async () => {
    const t = await sweeping();
    const results = await t.service.settleReport(project, t.card, { sweep: [{ item: 1, outcome: "done" }] }, [
      { sha: "a".repeat(40), subject: "docs(SWEEP-1): drop --old (sweep #1)" },
    ]);
    expect(results[0]).toMatchObject({ result: "fixed" });
    expect(t.ledger.get("app", 1)).toMatchObject({ status: "fixed", commit: "a".repeat(40) });
    t.setStatus("SWEEP-1", "done");
    await t.service.tick(project, t.cards());
    expect(t.ledger.get("app", 1)).toMatchObject({ status: "done", outcomeReason: "merged with SWEEP-1" });
  });

  it("records an obsolete item with its reason", async () => {
    const t = await sweeping();
    await t.service.settleReport(
      project,
      t.card,
      { sweep: [{ item: 2, outcome: "obsolete", reason: "the flag was renamed already" }] },
      [],
    );
    expect(t.ledger.get("app", 2)).toMatchObject({
      status: "obsolete",
      outcomeReason: "the flag was renamed already",
    });
  });

  it("promotes an item to a card of its own, with its reason", async () => {
    const t = await sweeping();
    await t.service.settleReport(
      project,
      t.card,
      { sweep: [{ item: 3, outcome: "promoted", reason: "the whole page is wrong" }] },
      [],
    );
    const fix = t.created.find((c) => c.id.startsWith("FIX-"));
    expect(fix).toMatchObject({ type: "fix", writeScope: ["docs/ops.md"], title: "Stale line 3" });
    expect(t.ledger.get("app", 3)).toMatchObject({
      status: "promoted",
      outcomeReason: `the whole page is wrong (${fix?.id})`,
    });
  });

  it("never writes 'the checks pass' as a criterion of the sweep card or a promoted card (sweep #21)", async () => {
    const t = await sweeping();
    await t.service.settleReport(
      project,
      t.card,
      { sweep: [{ item: 3, outcome: "promoted", reason: "the whole page is wrong" }] },
      [],
    );
    const fix = t.created.find((c) => c.id.startsWith("FIX-"));
    expect(fix?.acceptance.length).toBeGreaterThan(0);
    for (const c of [t.card, ...t.created]) {
      for (const criterion of c.acceptance) expect(criterion).not.toMatch(/CI is green|checks pass/i);
    }
  });

  it("returns a failed item to the ledger with its reason", async () => {
    const t = await sweeping();
    await t.service.settleReport(
      project,
      t.card,
      { sweep: [{ item: 4, outcome: "failed", reason: "the doc build breaks" }] },
      [],
    );
    expect(t.ledger.get("app", 4)).toMatchObject({
      status: "open",
      failures: 1,
      outcomeReason: "SWEEP-1: the doc build breaks",
    });
  });

  it("fails an item reported done without a commit naming it, or left out of the report", async () => {
    const t = await sweeping();
    await t.service.settleReport(project, t.card, { sweep: [{ item: 5, outcome: "done" }] }, []);
    expect(t.ledger.get("app", 5)).toMatchObject({ status: "open", failures: 1 });
    expect(t.ledger.get("app", 5)?.outcomeReason).toContain("no commit names `sweep #5`");
    expect(t.ledger.get("app", 6)).toMatchObject({ status: "open", failures: 1 });
    expect(t.ledger.get("app", 6)?.outcomeReason).toContain("left it out");
  });

  it("returns every item a cancelled sweep card held to the ledger", async () => {
    const t = await sweeping(2);
    await t.service.settleReport(
      project,
      t.card,
      {
        sweep: [
          { item: 1, outcome: "done" },
          { item: 2, outcome: "done" },
        ],
      },
      [
        { sha: "b".repeat(40), subject: "docs(SWEEP-1): two (sweep #2)" },
        { sha: "a".repeat(40), subject: "docs(SWEEP-1): one (sweep #1)" },
      ],
    );
    t.setStatus("SWEEP-1", "cancelled");
    await t.service.tick(project, t.cards());
    // Back in the ledger; the project already got its sweep card of the day (boros#1703).
    expect(t.ledger.get("app", 1)).toMatchObject({
      failures: 1,
      outcomeReason: "SWEEP-1 was cancelled",
      status: "open",
    });
    // Old enough to be taken by the next day's sweep card at once.
    t.later(DAY);
    await t.service.tick(project, t.cards());
    expect(t.ledger.get("app", 1)).toMatchObject({ failures: 1, sweepCard: "SWEEP-2" });
  });

  it("maps every item to its commit or its outcome in the checklist", async () => {
    const t = await sweeping(3);
    const commits = [{ sha: "c".repeat(40), subject: "docs(SWEEP-1): one (sweep #1)" }];
    await t.service.settleReport(
      project,
      t.card,
      {
        sweep: [
          { item: 1, outcome: "done" },
          { item: 2, outcome: "obsolete", reason: "gone" },
          { item: 3, outcome: "failed", reason: "too hard" },
        ],
      },
      commits,
    );
    expect(t.service.checklist("app", t.card, commits).split("\n")).toEqual([
      "### Sweep checklist",
      "",
      `- [x] #1 Stale line 1 (\`docs/ops.md\`): ${"c".repeat(12)} docs(SWEEP-1): one (sweep #1)`,
      "- [ ] #2 Stale line 2 (`docs/ops.md`): obsolete, gone",
      "- [ ] #3 Stale line 3 (`docs/ops.md`): not fixed, back in the sweep ledger (SWEEP-1: too hard)",
    ]);
  });

  it("is a no-op for a card that is not a sweep card", async () => {
    const t = await sweeping();
    expect(await t.service.settleReport(project, finder, { sweep: [] }, [])).toEqual([]);
    expect(t.service.brief("app", finder)).toBe("");
    expect(t.service.checklist("app", finder, [])).toBe("");
  });
});

describe("sweep cards: an item that fails 2 sweeps goes to the judge (HEART-125)", () => {
  /** Item 1 fails two sweeps: the second one sends it to the judge at the next tick. */
  async function failedTwice(judge?: TriageJudge) {
    const t = await sweeping(1, judge ? { judge } : {});
    await t.service.settleReport(project, t.card, { sweep: [{ item: 1, outcome: "failed" }] }, []);
    expect(t.ledger.get("app", 1)).toMatchObject({ status: "open", failures: 1 });
    t.setStatus("SWEEP-1", "done");
    t.later(4 * DAY);
    await t.service.tick(project, t.cards());
    const second = t.created.find((c) => c.id === "SWEEP-2") as Card;
    expect(t.ledger.get("app", 1)).toMatchObject({ status: "sweeping", sweepCard: "SWEEP-2" });
    await t.service.settleReport(project, second, { sweep: [{ item: 1, outcome: "failed" }] }, []);
    expect(t.ledger.get("app", 1)).toMatchObject({ status: "judging", failures: 2 });
    t.setStatus("SWEEP-2", "done");
    await t.service.tick(project, t.cards());
    return t;
  }

  it("drops it when the judge says so, with the judge's reason", async () => {
    const judge = judgeWith("drop");
    const t = await failedTwice(judge);
    expect(judge.asked).toEqual(["sweep-1"]);
    expect(t.ledger.get("app", 1)).toMatchObject({
      status: "obsolete",
      outcomeReason: "the judge: the judge chose drop",
    });
  });

  it("promotes it to a card when the judge says so", async () => {
    const t = await failedTwice(judgeWith("card"));
    expect(t.ledger.get("app", 1)?.status).toBe("promoted");
    expect(t.created.some((c) => c.id.startsWith("FIX-"))).toBe(true);
  });

  it("returns it to the ledger when the judge says retry", async () => {
    const t = await failedTwice(judgeWith("retry"));
    expect(t.ledger.get("app", 1)).toMatchObject({ failures: 2 });
    expect(["open", "sweeping"]).toContain(t.ledger.get("app", 1)?.status);
  });

  it("promotes it to a card when the judge gives no verdict", async () => {
    const t = await failedTwice(judgeWith(null));
    expect(t.ledger.get("app", 1)?.status).toBe("promoted");
    expect(t.ledger.get("app", 1)?.outcomeReason).toContain("the judge gave no verdict");
  });
});
