import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { concurrencyRules, exclusiveFilesIn, exclusiveGlobs } from "./concurrency";
import { ScopeRefresher } from "./scope-refresh-service";
import { fakeHistory } from "./scope-refresh-testing";
import { AGED_ROUNDS, type BatchPlan, holder, planBatch, scopesOf } from "./select";

/** The queue of 2026-12-11 17:50 (HEART-160): 39 Ready cards, 2 running, maxAgents 4. */
const fixture = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../test/fixtures/scheduler/2026-12-11-shared-files.json"),
    "utf8",
  ),
) as {
  maxAgents: number;
  sharedFileConcurrency: number;
  waited: Record<string, number>;
  files: string[];
  cards: Array<Partial<Card> & { id: string }>;
};

function card(p: Partial<Card> & { id: string }): Card {
  return {
    title: p.id,
    project: "boros",
    repo: "boros",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v0.4",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-12-10T00:00:00Z",
    ...p,
  };
}

const cards = fixture.cards.map((c) => card(c));
const ready = cards.filter((c) => c.status === "ready");
const running = cards.filter((c) => c.status !== "ready");
const rules = concurrencyRules(
  { mergeablePaths: [], exclusivePaths: [] },
  fixture.sharedFileConcurrency,
  new Map([["boros", exclusiveFilesIn(fixture.files, exclusiveGlobs({ exclusivePaths: [] }))]]),
);
const AGED = Object.keys(fixture.waited);
const HELD_BACK = ["FIX-210", "FIX-213", "FIX-216", "FIX-217", "FIX-221", "FIX-225"];

/** The scope hygiene's pass over the Ready cards, as the tick runs it before it plans. */
async function hygiene(): Promise<Card[]> {
  const project: Project = {
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: "/repo/boros", github: "o/boros" }],
  };
  const refresher = new ScopeRefresher({
    db: new Db(":memory:"),
    save: async () => {},
    comment: async () => {},
    audit: () => {},
    setStatus: async () => {},
    note: () => {},
    warn: () => {},
    history: async () => fakeHistory({}),
    head: async () => ({ ref: "origin/main", sha: "c0ffee" }),
    files: () => fixture.files,
  });
  const out = await refresher.refreshAll(project, ready, new Set(["ready"]), cards);
  for (const c of out) expect([c.id, refresher.pending("boros", c.id)]).toEqual([c.id, false]);
  return out;
}

interface Round {
  plan: BatchPlan;
  started: string[];
  running: number;
}

/**
 * The heart's rounds from the snapshot: each round the cards whose run is over end, the batch is planned with the
 * rounds each card waited, the picked cards start (each runs `runRounds` rounds) and the waiting cards age. The two
 * running cards end at `runningEnd`.
 */
function simulate(queue: Card[], rounds: number, runRounds = 3, runningEnd = 4): Round[] {
  const active = new Map<string, { card: Card; endsAt: number }>(
    running.map((c) => [c.id, { card: c, endsAt: runningEnd }]),
  );
  let left = [...queue];
  let waited = new Map(Object.entries(fixture.waited));
  const log: Round[] = [];
  for (let round = 1; round <= rounds; round++) {
    for (const [id, run] of active) if (run.endsAt <= round) active.delete(id);
    const leased = [...active.values()].map((x) => holder(x.card.id, scopesOf(x.card), x.card));
    const plan = planBatch(
      { cards: left, frozenContracts: new Set(), leased, rules, waited },
      fixture.maxAgents - active.size,
    );
    for (const c of plan.picked) active.set(c.id, { card: c, endsAt: round + runRounds });
    const started = plan.picked.map((c) => c.id);
    left = left.filter((c) => !started.includes(c.id));
    waited = new Map([...plan.waiting.keys()].map((id) => [id, (waited.get(id) ?? 0) + 1]));
    log.push({ plan, started, running: active.size });
  }
  return log;
}

describe("the queue of 2026-12-11 17:50 (HEART-160)", () => {
  it("is the queue of that day: 39 Ready, 2 running, maxAgents 4, the shared files as counted", () => {
    expect([ready.length, running.length, fixture.maxAgents]).toEqual([39, 2, 4]);
    const count = (path: string) => ready.filter((c) => c.writeScope.includes(path)).length;
    expect({
      operations: count("docs/operations.md"),
      setup: count("apps/heart/test/heart-setup.ts"),
      heart: count("apps/heart/src/heart.ts"),
      head: count("brain/head.md"),
      heartTest: count("apps/heart/src/heart.test.ts"),
      shared: count("packages/shared/src/**"),
      heartFolder: count("apps/heart/src/heart/**"),
    }).toEqual({ operations: 13, setup: 9, heart: 9, head: 8, heartTest: 8, shared: 6, heartFolder: 6 });
    for (const id of AGED) expect(fixture.waited[id]).toBeGreaterThan(AGED_ROUNDS);
  });

  it("narrows every contested folder glob before the cards plan", async () => {
    const narrowed = await hygiene();
    const folders = narrowed.filter((c) => c.writeScope.some((w) => w.includes("**")));
    expect(folders.map((c) => c.id)).toEqual([]);
    expect(narrowed.find((c) => c.id === "HEART-71")?.writeScope).toEqual([
      "apps/heart/src/heart/cards.ts",
      "packages/shared/src/events.ts",
      "apps/ui/src/components/CardTimeline.tsx",
      "docs/operations.md",
      "apps/heart/src/heart.ts",
    ]);
  });

  it("starts more than 2 cards, fills maxAgents and holds back none of the small fixes", async () => {
    const log = simulate(await hygiene(), 6);
    const started = log.flatMap((r) => r.started);
    // The two free slots fill at once, and once the running cards end the heart runs maxAgents fangs.
    expect(log[0]?.started).toHaveLength(fixture.maxAgents - running.length);
    expect(started.length).toBeGreaterThan(2);
    expect(Math.max(...log.map((r) => r.running))).toBe(fixture.maxAgents);
    // The small fixes the aged cards' folders held back wait for nothing any more: only for a free slot.
    for (const r of log) expect(HELD_BACK.filter((id) => r.plan.waiting.has(id))).toEqual([]);
    // At most one aged card holds a reservation at a time: the others wait without holding files.
    for (const r of log) expect(r.plan.reserving.size).toBeLessThanOrEqual(1);
  });
});
