import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { JudgeAsk } from "../judge/judge";
import type { JudgeAnswer } from "../sessions/protocol";
import { concurrencyRules } from "./concurrency";
import { ScopeRefresher } from "./scope-refresh-service";
import { fakeHistory } from "./scope-refresh-testing";
import { AGED_ROUNDS, holder, planBatch, scopesOf } from "./select";

function card(p: Partial<Card> & { id: string }): Card {
  return {
    title: p.id,
    project: "boros",
    repo: "boros",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v0.1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-12-01T00:00:00Z",
    ...p,
  };
}

const FILES = [
  "apps/heart/src/heart/actions.ts",
  "apps/heart/src/heart/cards.ts",
  "apps/heart/src/heart/heads.ts",
  "apps/heart/src/db/migrations/0001-init.ts",
  "apps/heart/src/db/database.ts",
  "brain/changelog.d/HEART-1.md",
  "docs/operations.md",
];

/** A refresher over a fake default branch with FILES tracked, recording what it saves and asks the judge. */
function setup(judge?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>) {
  const project: Project = {
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: "/repo/boros", github: "o/boros" }],
  };
  const saved: Card[] = [];
  const asked: JudgeAsk[] = [];
  const refresher = new ScopeRefresher({
    db: new Db(":memory:"),
    save: async (_p, c) => {
      saved.push(c);
    },
    comment: async () => {},
    audit: () => {},
    setStatus: async () => {},
    judge: judge
      ? async (ask) => {
          asked.push(ask);
          return judge(ask);
        }
      : undefined,
    note: () => {},
    warn: () => {},
    history: async () => fakeHistory({}),
    head: async () => ({ ref: "origin/main", sha: "c0ffee" }),
    files: () => FILES,
  });
  return { project, refresher, saved, asked };
}

const decide = (id: string, choice: string): JudgeAnswer => ({
  id,
  verdict: "decide",
  choice,
  rationale: "the card changes the card cache only",
  confidence: "high",
  reversalCost: "low",
  door: "two-way",
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
}

const READY = new Set(["ready" as const]);

describe("scope hygiene narrows contested folder globs (HEART-160)", () => {
  const wide = card({
    id: "HEART-71",
    writeScope: ["apps/heart/src/heart/**", "docs/operations.md"],
    createdAt: "2026-12-01T00:00:00Z",
  });
  const small = card({
    id: "FIX-210",
    writeScope: ["apps/heart/src/heart/cards.ts"],
    createdAt: "2026-12-10T00:00:00Z",
  });
  const running = card({ id: "FIX-1", writeScope: ["docs/operations.md"], status: "in_progress" });

  it("asks the judge to narrow a folder other Ready cards write, and holds the card until it decides", async () => {
    let answer: (a: JudgeAnswer[]) => void = () => {};
    const t = setup(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const writers = [wide, small, running];
    await t.refresher.refreshAll(t.project, [wide, small], READY, writers);
    expect(t.refresher.pending("boros", "HEART-71")).toBe(true);
    expect(t.asked[0]?.questions[0]?.text).toContain(
      "HEART-71's write scope holds apps/heart/src/heart/**, a whole folder of 3 files: other Ready or running cards also write in it (FIX-210)",
    );
    expect(t.asked[0]?.questions[0]?.options).toContain("Narrow to: apps/heart/src/heart/actions.ts");

    // While the judge decides, the card is not startable, so it reserves nothing, aged or not: FIX-210 starts.
    const rules = concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, 2, new Map([["boros", []]]));
    const plan = planBatch(
      {
        cards: [wide, small],
        frozenContracts: new Set(),
        leased: [holder(running.id, scopesOf(running), running)],
        rules,
        waited: new Map([["HEART-71", AGED_ROUNDS + 1]]),
      },
      4,
      (c) => !t.refresher.pending("boros", c.id),
    );
    expect(plan.reserving).toEqual(new Set());
    expect(plan.picked.map((c) => c.id)).toEqual(["FIX-210"]);

    answer([decide("f1", "Narrow to: apps/heart/src/heart/actions.ts")]);
    await until(() => !t.refresher.pending("boros", "HEART-71"));
    expect(t.saved.at(-1)?.writeScope).toEqual(["apps/heart/src/heart/actions.ts", "docs/operations.md"]);
  });

  it("narrows to the files the card's text names without asking the judge", async () => {
    const t = setup(async () => {
      throw new Error("not asked");
    });
    const named = { ...wide, acceptance: ["heads.ts says why a card waits"] };
    const [after] = await t.refresher.refreshAll(t.project, [named], READY, [named, small]);
    expect(after?.writeScope).toEqual(["apps/heart/src/heart/heads.ts", "docs/operations.md"]);
    expect(t.asked).toEqual([]);
  });

  it("leaves a folder no other card writes, a migrations folder and a changelog folder as they are", async () => {
    const t = setup(async () => {
      throw new Error("not asked");
    });
    const db = card({ id: "HEART-80", writeScope: ["apps/heart/src/db/**", "brain/changelog.d/**"] });
    const other = card({
      id: "FIX-2",
      writeScope: ["apps/heart/src/db/database.ts", "brain/changelog.d/FIX-2.md"],
    });
    const [a, b] = await t.refresher.refreshAll(t.project, [wide, db], READY, [wide, db, other]);
    expect(a?.writeScope).toEqual(wide.writeScope);
    expect(b?.writeScope).toEqual(db.writeScope);
    expect(t.saved).toEqual([]);
    expect(t.refresher.pending("boros", "HEART-71")).toBe(false);
  });

  it("asks about a folder once: one the judge keeps is never asked about again", async () => {
    const t = setup(async (ask) => ask.questions.map((q) => decide(q.id, "Keep apps/heart/src/heart/**")));
    await t.refresher.refreshAll(t.project, [wide], READY, [wide, small]);
    await until(() => !t.refresher.pending("boros", "HEART-71"));
    await t.refresher.refreshAll(t.project, [wide], READY, [wide, small]);
    expect(t.refresher.pending("boros", "HEART-71")).toBe(false);
    expect(t.asked).toHaveLength(1);
  });
});
