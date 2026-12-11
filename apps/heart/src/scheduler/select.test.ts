import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  type ConcurrencyRules,
  concurrencyRules,
  conflictWith,
  type Holder,
  STRICT_RULES,
} from "./concurrency";
import { AGED_ROUNDS, frozenContracts, holder, planBatch, scopesOf } from "./select";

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
    writeScope: [`src/${p.id}/**`],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-12-01T00:00:00Z",
    ...p,
  };
}

const shared = (limit: number): ConcurrencyRules =>
  concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, limit, new Map([["boros", []]]));
const lease = (c: Card): Holder => holder(c.id, scopesOf(c), c);

describe("waiting cards that hold a lease (FIX-190)", () => {
  const running = card({ id: "R-1", writeScope: ["src/f.ts"], status: "in_progress" });
  const first = card({
    id: "HEART-82",
    writeScope: ["src/f.ts", "src/a.ts"],
    createdAt: "2026-12-01T00:00:00Z",
  });
  const second = card({
    id: "HEART-36",
    writeScope: ["src/f.ts", "src/b.ts"],
    createdAt: "2026-12-02T00:00:00Z",
  });
  const input = (leased: Holder[], rules: ConcurrencyRules, waited = new Map<string, number>()) => ({
    cards: [first, second],
    frozenContracts: frozenContracts([first, second]),
    leased,
    rules,
    waited,
  });

  it("starts the first waiting card in order when two waiting cards hold leases on the running card's file", () => {
    // Both waiting cards still hold a lease (a start in flight, a lease kept over a restart).
    const plan = planBatch(input([lease(running), lease(first), lease(second)], shared(2)), 1);
    expect(plan.picked.map((c) => c.id)).toEqual(["HEART-82"]);
    expect(plan.waiting.get("HEART-36")).toBe(
      "2 cards already write src/f.ts (R-1, HEART-82), the limit of scheduler.sharedFileConcurrency (2)",
    );
  });

  it("starts the first waiting card in order when both are aged", () => {
    const aged = new Map([
      ["HEART-82", AGED_ROUNDS + 1],
      ["HEART-36", AGED_ROUNDS + 1],
    ]);
    const plan = planBatch(input([lease(running), lease(first), lease(second)], shared(2), aged), 1);
    expect(plan.picked.map((c) => c.id)).toEqual(["HEART-82"]);
  });

  it("keeps a leased card's files from the cards behind it when another path picks only them", () => {
    // HEART-82's start is in flight; a bite of HEART-36 must not take the file next to it under strict rules.
    const plan = planBatch(
      input([lease(first)], STRICT_RULES),
      1,
      () => true,
      (c) => c.id === "HEART-36",
    );
    expect(plan.picked).toEqual([]);
    expect(plan.waiting.get("HEART-36")).toBe("its write scope overlaps HEART-82 (src/f.ts)");
  });

  it("keeps the shared-file limit for a card without a lease while a leased card waits", () => {
    // A main fix launched whatever the write scopes: its start is in flight (Ready, leased), and it waits in the plan
    // for the exclusive file a running card holds. Its lease still counts on src/f.ts.
    const rules = concurrencyRules(
      { mergeablePaths: [], exclusivePaths: ["src/g/**"] },
      2,
      new Map([["boros", ["src/g/x.ts"]]]),
    );
    const exclusive = card({ id: "X-1", writeScope: ["src/g/x.ts"], status: "in_progress" });
    const fix = card({
      id: "FIX-1",
      writeScope: ["src/f.ts", "src/g/x.ts"],
      createdAt: "2026-12-01T00:00:00Z",
    });
    const later = card({ id: "C-1", writeScope: ["src/f.ts"], createdAt: "2026-12-02T00:00:00Z" });
    const plan = planBatch(
      {
        cards: [fix, later],
        frozenContracts: new Set<string>(),
        leased: [lease(running), lease(exclusive), lease(fix)],
        rules,
      },
      1,
    );
    expect(plan.waiting.get("FIX-1")).toBe("it must not share src/g/x.ts with X-1: exclusive path");
    expect(plan.picked).toEqual([]);
    expect(plan.waiting.get("C-1")).toBe(
      "2 cards already write src/f.ts (R-1, FIX-1), the limit of scheduler.sharedFileConcurrency (2)",
    );
  });

  it("still counts the lease of a card the plan leaves out", () => {
    const plan = planBatch(input([lease(running), lease(first)], shared(2)), 1, (c) => c.id !== "HEART-82");
    expect(plan.picked).toEqual([]);
    expect(plan.waiting.get("HEART-36")).toBe(
      "2 cards already write src/f.ts (R-1, HEART-82), the limit of scheduler.sharedFileConcurrency (2)",
    );
  });
});

/** A small seeded generator, so a failing case can be replayed from its seed. */
function generator(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe("waiting never deadlocks (FIX-190, property)", () => {
  const FILES = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d/**", "src/d/e.ts", "src/**"];
  const TYPES: Card["type"][] = ["feat", "feat", "fix", "refactor"];

  function scenario(seed: number) {
    const rnd = generator(seed);
    const one = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
    const scope = () => [...new Set(Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => one(FILES)))];
    const running = Array.from({ length: Math.floor(rnd() * 3) }, (_, i) =>
      card({ id: `R-${i + 1}`, writeScope: scope(), type: one(TYPES), status: "in_progress" }),
    );
    const ready = Array.from({ length: 2 + Math.floor(rnd() * 4) }, (_, i) =>
      card({
        id: `W-${i + 1}`,
        writeScope: scope(),
        type: one(TYPES),
        createdAt: `2026-12-01T00:${String(10 + i).padStart(2, "0")}:00Z`,
      }),
    );
    // Waiting cards may hold a lease (a start in flight, a lease kept over a restart) and may be aged.
    const leased = [...running, ...ready.filter(() => rnd() < 0.4)].map(lease);
    const waited = new Map(ready.filter(() => rnd() < 0.5).map((c) => [c.id, AGED_ROUNDS + 1]));
    const rules = shared(1 + Math.floor(rnd() * 3));
    return { running, ready, leased, waited, rules };
  }

  it("never makes two waiting cards wait for each other, and starts a card whenever one can start", () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const { running, ready, leased, waited, rules } = scenario(seed);
      const plan = planBatch(
        { cards: ready, frozenContracts: frozenContracts(ready), leased, rules, waited },
        1,
      );
      const waiting = new Set(plan.waiting.keys());
      const runningIds = new Set(running.map((c) => c.id));
      const known = new Set([...runningIds, ...ready.map((c) => c.id)]);
      // What frees each waiting card is a card of the plan: a running card, or a Ready one ahead of it.
      for (const [id, by] of plan.blockedBy) {
        expect([seed, id, by.length > 0]).toEqual([seed, id, true]);
        for (const other of by) expect([seed, id, other, known.has(other)]).toEqual([seed, id, other, true]);
      }
      // Following what each waiting card waits for always ends at a card that does not wait for a write scope (one
      // running, picked, or only waiting for a slot), never in a loop of waiting cards.
      const ends = (id: string, seen: Set<string>): boolean => {
        if (!waiting.has(id)) return true;
        if (seen.has(id)) return false;
        const next = new Set([...seen, id]);
        return (plan.blockedBy.get(id) ?? []).some((x) => ends(x, next));
      };
      for (const id of waiting) expect([seed, id, ends(id, new Set())]).toEqual([seed, id, true]);
      // A picked card without a lease breaks no rule next to every lease, waiting or not, and the cards picked
      // before it: a start in flight keeps its files from the cards without a lease.
      const leasedIds = new Set(leased.map((h) => h.id));
      const takers: Holder[] = [...leased];
      for (const c of plan.picked) {
        if (leasedIds.has(c.id)) continue;
        const me = lease(c);
        expect([seed, c.id, conflictWith(me, takers, rules)]).toEqual([seed, c.id, null]);
        takers.push(me);
      }
      // A free slot and a card that could start next to the running cards alone: something starts.
      const alone = ready.filter(
        (c) =>
          planBatch(
            {
              cards: [c],
              frozenContracts: new Set(),
              leased: running.map(lease),
              rules,
              waited: new Map(),
            },
            1,
          ).picked.length === 1,
      );
      if (alone.length > 0 && plan.picked.length === 0)
        // Only a reservation for an aged card that waits for a running card (FIX-99), or the lease of a start in flight,
        // may hold them all back.
        for (const id of alone.map((c) => c.id).filter((x) => waiting.has(x))) {
          const inFlight = (plan.blockedBy.get(id) ?? []).some((x) => leasedIds.has(x) && !runningIds.has(x));
          expect([seed, id, plan.reserving.size > 0 || inFlight]).toEqual([seed, id, true]);
        }
    }
  });
});

describe("aged reservations hold only what their card could use (HEART-160)", () => {
  // X-1 runs on src/a.ts. OLD-1, aged, waits for it. BIG-1, aged later, waits behind OLD-1's reservation on src/a.ts and
  // also writes src/b.ts and src/c.ts, which two small cards want.
  const running = card({ id: "X-1", writeScope: ["src/a.ts"], status: "in_progress" });
  const old = card({ id: "OLD-1", writeScope: ["src/a.ts", "src/d.ts"], createdAt: "2026-12-01T00:00:00Z" });
  const big = card({
    id: "BIG-1",
    writeScope: ["src/a.ts", "src/b.ts", "src/c.ts"],
    createdAt: "2026-12-02T00:00:00Z",
  });
  const small1 = card({ id: "FIX-1", writeScope: ["src/b.ts"], createdAt: "2026-12-03T00:00:00Z" });
  const small2 = card({ id: "FIX-2", writeScope: ["src/c.ts"], createdAt: "2026-12-04T00:00:00Z" });
  const small3 = card({ id: "FIX-3", writeScope: ["src/d.ts"], createdAt: "2026-12-05T00:00:00Z" });
  const waited = new Map([
    ["OLD-1", AGED_ROUNDS + 1],
    ["BIG-1", AGED_ROUNDS + 1],
  ]);
  const input = {
    cards: [old, big, small1, small2, small3],
    frozenContracts: new Set<string>(),
    leased: [lease(running)],
    rules: STRICT_RULES,
    waited,
  };

  it("lets smaller cards take the files of an aged card that waits behind another one's reservation", () => {
    const plan = planBatch(input, 4);
    expect(plan.waiting.get("BIG-1")).toBe("its write scope overlaps X-1 (src/a.ts)");
    // OLD-1 is ahead of it for src/a.ts: BIG-1 could not start once X-1 ends, so it holds nothing.
    expect(plan.reserving).toEqual(new Set(["OLD-1"]));
    expect(plan.picked.map((c) => c.id)).toEqual(["FIX-1", "FIX-2"]);
  });

  it("still holds the files of the aged card that is next for all of them", () => {
    const plan = planBatch(input, 4);
    // OLD-1 could start as soon as X-1 ends: its other file waits for it.
    expect(plan.waiting.get("FIX-3")).toBe(
      "src/d.ts is reserved for OLD-1 until X-1 ends (OLD-1 waited 3 rounds)",
    );
    expect(plan.reserved.get("FIX-3")).toMatchObject({ by: "OLD-1", until: "X-1" });
  });

  it("gives the aged card behind its reservation back once the first one starts", () => {
    // X-1 ended: OLD-1 starts, and BIG-1, now next for its files, holds them while it waits for OLD-1.
    const plan = planBatch({ ...input, cards: [old, big, small2], leased: [] }, 4);
    expect(plan.picked.map((c) => c.id)).toEqual(["OLD-1"]);
    expect(plan.reserved.get("FIX-2")).toMatchObject({ by: "BIG-1", until: "OLD-1" });
  });
});
