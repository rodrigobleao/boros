import type { QueueEntryView } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { Combined } from "./combined";
import { INFRA_RETRY_MS, type Joining, MergeQueue, type Turn } from "./queue";
import { QueueStore } from "./store";

const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

const joining = (card: string, extra: Partial<Joining> = {}): Joining => ({
  project: "app",
  card,
  title: `Card ${card}`,
  repo: "web",
  risk: "low",
  critical: false,
  dependsOn: [],
  files: [`src/${card}.ts`],
  diffSize: 10,
  pr: { number: 1, url: "memory://pr/1" },
  ...extra,
});

/** A queue whose combined CI is red whenever a batch holds one of `bad`, and whose lock is a plain chain. */
function setup(
  opts: {
    bad?: string[];
    combined?: (cards: QueueEntryView[]) => Combined;
    db?: Db;
    /** Main's red incident (FIX-110) while set. */
    incident?: { current: { fixCard: string | null } | null };
  } = {},
) {
  const db = opts.db ?? new Db(":memory:");
  const clock = { now: new Date("2026-12-09T12:00:00Z").getTime() };
  if (!opts.db) dbs.push(db);
  const tested: string[][] = [];
  const merged: string[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  const queue = new MergeQueue({
    store: new QueueStore(db),
    lock: <T>(fn: () => Promise<T>) => {
      const next = chain.then(fn, fn);
      chain = next.catch(() => {});
      return next;
    },
    testCombined: async (_project, cards) => {
      tested.push(cards.map((c) => c.card));
      if (opts.combined) return opts.combined(cards);
      return cards.some((c) => opts.bad?.includes(c.card))
        ? { state: "failure", checks: ["test"] }
        : { state: "success" };
    },
    now: () => new Date(clock.now),
    ...(opts.incident ? { mainIncident: () => opts.incident?.current ?? null } : {}),
  });
  /** A card reaches its merge: its step records the merge and says whether CI had been tested in its batch. */
  const reach = (card: string, extra: Partial<Joining> = {}) =>
    queue.turn(
      joining(card, extra),
      async (tested) => {
        merged.push(card);
        return tested ? "tested" : "alone";
      },
      () => null,
    );
  return { db, queue, tested, merged, reach, clock };
}

describe("the merge queue", () => {
  it("merges a lone card on its own CI", async () => {
    const t = setup();
    expect(await t.reach("A")).toEqual({ kind: "ran", result: "alone" });
    expect(t.tested).toEqual([]);
    expect(t.queue.view().removed[0]).toMatchObject({ card: "A", outcome: "merged" });
  });

  it("tests cards with disjoint files together, then merges them in order", async () => {
    const t = setup();
    // Joined together: one batch, one combined CI run.
    const results = await Promise.all([t.reach("A"), t.reach("B"), t.reach("C")]);
    expect(t.merged).toEqual(["A", "B", "C"]);
    expect(t.tested).toEqual([["A", "B", "C"]]);
    expect(results.every((r) => r.kind === "ran" && r.result === "tested")).toBe(true);
  });

  it("drops the culprit of a red batch, merges the rest without anyone, and blames it with the failing check", async () => {
    const t = setup({ bad: ["C"] });
    const [, b, c, d] = await Promise.all([t.reach("A"), t.reach("B"), t.reach("C"), t.reach("D")]);
    expect(c).toEqual<Turn<string>>({ kind: "red", checks: ["test"] });
    expect(b).toEqual({ kind: "ran", result: "tested" });
    expect(d?.kind).toBe("ran");
    expect(t.merged).toEqual(["A", "B", "D"]);
    const removal = t.queue.view().removed.find((r) => r.card === "C");
    expect(removal).toMatchObject({ outcome: "culprit" });
    expect(removal?.reason).toContain("test");
  });

  it("goes one card at a time where CI cannot run on a combined commit", async () => {
    const t = setup({ combined: () => ({ state: "untestable", why: "no remote" }) });
    const results = await Promise.all([t.reach("A"), t.reach("B"), t.reach("C")]);
    expect(results.map((r) => (r.kind === "ran" ? r.result : r.kind))).toEqual(["alone", "alone", "alone"]);
    expect(t.merged).toEqual(["A", "B", "C"]);
    // Tried once: the repository is not batched again for a while.
    expect(t.tested).toEqual([["A", "B", "C"]]);
  });

  it("never blames a card when the combined CI did not run: it waits and tries again", async () => {
    let runs = 0;
    const t = setup({
      combined: () =>
        ++runs === 1 ? { state: "infra", why: "the run was cancelled" } : { state: "success" },
    });
    const all = Promise.all([t.reach("A"), t.reach("B")]);
    await t.queue.idle();
    expect(t.merged).toEqual([]);
    expect(t.queue.view().queue.map((e) => e.note)).toEqual([
      expect.stringContaining("the run was cancelled: trying again at"),
      expect.stringContaining("the run was cancelled"),
    ]);
    // Not due yet: nothing is tested again.
    t.queue.poke();
    await t.queue.idle();
    expect(t.tested).toHaveLength(1);
    t.clock.now += INFRA_RETRY_MS;
    t.queue.poke();
    expect((await all).map((r) => r.kind)).toEqual(["ran", "ran"]);
    expect(t.tested).toEqual([
      ["A", "B"],
      ["A", "B"],
    ]);
    expect(t.queue.view().removed.some((r) => r.outcome === "culprit")).toBe(false);
  });

  it("stops a culprit search when a test in it does not run, blaming nobody", async () => {
    let runs = 0;
    const t = setup({
      combined: (cards) =>
        ++runs === 1
          ? { state: "failure", checks: ["test"] }
          : runs === 2
            ? { state: "infra", why: "a runner was lost" }
            : cards.some((c) => c.card === "B")
              ? { state: "failure", checks: ["test"] }
              : { state: "success" },
    });
    const all = Promise.all([t.reach("A"), t.reach("B")]);
    await t.queue.idle();
    expect(t.queue.view().removed).toEqual([]);
    t.clock.now += INFRA_RETRY_MS;
    t.queue.poke();
    const [a, b] = await all;
    expect(a?.kind).toBe("ran");
    expect(b).toEqual({ kind: "red", checks: ["test"] });
  });

  it("pauses while main is red, except main's own fix card, and resumes when it is green", async () => {
    const incident = { current: { fixCard: "MAINFIX" } as { fixCard: string | null } | null };
    const t = setup({ incident });
    const a = t.reach("A");
    const fix = t.reach("MAINFIX", { critical: true, fix: true });
    expect(await fix).toEqual({ kind: "ran", result: "alone" });
    await t.queue.idle();
    expect(t.merged).toEqual(["MAINFIX"]);
    incident.current = null;
    t.queue.poke();
    await a;
    expect(t.merged).toEqual(["MAINFIX", "A"]);
  });

  it("never searches a culprit against a red main: a red batch waits for main instead", async () => {
    const incident = { current: null as { fixCard: string | null } | null };
    const t = setup({
      combined: () => {
        // Main turns red while the batch's CI runs.
        incident.current = { fixCard: null };
        return { state: "failure", checks: ["test"] };
      },
      incident,
    });
    const all = Promise.all([t.reach("A"), t.reach("B")]);
    await t.queue.idle();
    expect(t.tested).toEqual([["A", "B"]]);
    expect(t.queue.view().removed).toEqual([]);
    expect(t.queue.view().queue.map((e) => e.note)).toEqual([
      "waiting for the default branch to be green",
      "waiting for the default branch to be green",
    ]);
    t.queue.leave("app", "A", "test over");
    t.queue.leave("app", "B", "test over");
    await all;
  });

  it("puts a critical fix ahead of a critical card of another type", async () => {
    const t = setup();
    await Promise.all([
      t.reach("A"),
      t.reach("FEAT", { critical: true }),
      t.reach("FIX", { critical: true, fix: true }),
    ]);
    expect(t.merged).toEqual(["FIX", "FEAT", "A"]);
  });

  it("lets a critical card jump the cards waiting, and no other card", async () => {
    const t = setup();
    const others = [t.reach("A"), t.reach("B", { critical: false })];
    const fix = t.reach("FIX", { critical: true });
    await Promise.all([...others, fix]);
    expect(t.merged).toEqual(["FIX", "A", "B"]);
    // Tested alone, then the queue is rebuilt behind it.
    expect(t.tested).toEqual([["A", "B"]]);
  });

  it("waits for a queued dependency to reach its merge, then merges after it", async () => {
    const t = setup();
    t.queue.join(joining("DEP"));
    const dependent = t.reach("USER", { dependsOn: ["DEP"] });
    await t.queue.idle();
    expect(t.merged).toEqual([]);
    await Promise.all([t.reach("DEP"), dependent]);
    expect(t.merged).toEqual(["DEP", "USER"]);
  });

  it("prunes a queued card whose run no longer goes on, so the dependent waiting for it merges", async () => {
    const t = setup();
    t.queue.join(joining("DEP"));
    t.queue.join(joining("LIVE"));
    const dependent = t.reach("USER", { dependsOn: ["DEP"] });
    await t.queue.idle();
    expect(t.merged).toEqual([]);
    const pruned = t.queue.prune((e) => (e.card === "DEP" ? "its card is cancelled" : null));
    expect(pruned).toEqual(["app/DEP"]);
    expect(await dependent).toEqual({ kind: "ran", result: "alone" });
    expect(t.queue.view().removed.find((r) => r.card === "DEP")?.reason).toBe("its card is cancelled");
    expect(t.queue.isQueued("app", "LIVE")).toBe(true);
  });

  it("never prunes a card whose merge step waits now", async () => {
    const t = setup();
    t.queue.join(joining("DEP"));
    const waiting = t.reach("USER", { dependsOn: ["DEP"] });
    expect(t.queue.prune(() => "stale")).toEqual(["app/DEP"]);
    expect(await waiting).toEqual({ kind: "ran", result: "alone" });
  });

  it("keeps a card waiting for approval out of the merge order until it is approved", async () => {
    const t = setup();
    t.queue.awaitApproval(joining("HIGH", { risk: "high" }));
    expect(t.queue.view().waiting.map((e) => e.card)).toEqual(["HIGH"]);
    expect(t.queue.view().queue).toEqual([]);
    t.queue.approved("app", "HIGH");
    expect(t.queue.view().queue.map((e) => e.card)).toEqual(["HIGH"]);
  });

  it("tells a waiting card it was dropped, with the reason", async () => {
    const t = setup();
    const a = t.reach("A");
    const b = t.reach("B", { files: ["src/A.ts"] });
    t.queue.leave("app", "B", "the user dropped it");
    expect(await b).toEqual({ kind: "dropped", reason: "the user dropped it" });
    await a;
    expect(t.queue.view().removed.find((r) => r.card === "B")?.reason).toBe("the user dropped it");
  });

  it("keeps every card's place and the approvals across a restart", async () => {
    const db = new Db(":memory:");
    dbs.push(db);
    const before = setup({ db });
    before.queue.join(joining("A"));
    before.queue.awaitApproval(joining("HIGH", { risk: "high" }));
    before.queue.join(joining("B"));
    const after = setup({ db });
    expect(after.queue.view().waiting.map((e) => e.card)).toEqual(["HIGH"]);
    // B rejoins first after the restart, yet A keeps its place ahead of it.
    after.queue.join(joining("B"));
    after.queue.join(joining("A"));
    expect(after.queue.view().queue.map((e) => e.card)).toEqual(["A", "B"]);
  });

  it("queues a card again whose test or merge a restart cut short", () => {
    const db = new Db(":memory:");
    dbs.push(db);
    const before = setup({ db });
    before.queue.join(joining("A"));
    new QueueStore(db).update("app", "A", { state: "merging", note: "merging" });
    const after = setup({ db });
    expect(after.queue.view().queue).toEqual([expect.objectContaining({ card: "A", state: "queued" })]);
  });
});
