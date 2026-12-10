import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { decideParallelism } from "./parallel";
import { producedContracts, unknownContracts, unproducedContracts } from "./preflight";
import { effectiveRisk } from "./risk";
import { parseScope, scopesOverlap } from "./scope";
import { refreshScope } from "./scope-refresh";
import { fakeHistory } from "./scope-refresh-testing";
import { blockers, frozenContracts, holder, pickBatch, planBatch, readyQueue } from "./select";

let n = 0;
function card(p: Partial<Card> & { id: string }): Card {
  n++;
  return {
    title: p.id,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [`src/${p.id}/**`],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: `2026-12-0${(n % 9) + 1}T00:00:00Z`,
    ...p,
  };
}

const base = { frozenContracts: new Set<string>(), leased: [] };

describe("write scopes", () => {
  it("detects overlap by static prefix within the same repo", () => {
    expect(scopesOverlap(parseScope("src/auth/**", "web"), parseScope("src/**/*.ts", "web"))).toBe(true);
    expect(scopesOverlap(parseScope("src/auth/**", "web"), parseScope("src/orders/**", "web"))).toBe(false);
    expect(scopesOverlap(parseScope("api:src/**", "web"), parseScope("src/**", "web"))).toBe(false);
  });
});

describe("readyQueue", () => {
  it("never picks a backlog card, even a critical fix with nothing else to run", () => {
    const cards = [
      card({ id: "B-1", status: "backlog", backlog: "near-term", type: "fix", priorityCritical: true }),
      card({ id: "B-2", status: "backlog", backlog: "long-term", writeScope: [], acceptance: [] }),
    ];
    expect(readyQueue({ ...base, cards })).toEqual([]);
    expect(pickBatch({ ...base, cards }, 4)).toEqual([]);
  });

  it("waits for dependencies and frozen contracts", () => {
    const cards = [
      card({ id: "A-1", status: "done" }),
      card({ id: "A-2", dependsOn: ["A-1"] }),
      card({ id: "A-3", dependsOn: ["A-9"] }),
      card({ id: "A-4", consumes: ["contract:api@v1"] }),
    ];
    expect(readyQueue({ ...base, cards }).map((c) => c.id)).toEqual(["A-2"]);
    const frozen = { ...base, cards, frozenContracts: new Set(["contract:api@v1"]) };
    expect(
      readyQueue(frozen)
        .map((c) => c.id)
        .sort(),
    ).toEqual(["A-2", "A-4"]);
  });

  it("orders critical bugs, then critical path, then version, then age", () => {
    const cards = [
      card({ id: "B-1", version: "v2", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "B-2", version: "v1", createdAt: "2026-01-02T00:00:00Z" }),
      card({ id: "B-3", version: "v1", createdAt: "2026-01-03T00:00:00Z" }),
      card({ id: "B-4", status: "ready", dependsOn: ["B-3"] }),
      card({ id: "B-5", type: "fix", priorityCritical: true, version: "v3" }),
    ];
    const order = readyQueue({ ...base, cards }).map((c) => c.id);
    expect(order).toEqual(["B-5", "B-3", "B-2", "B-1"]);
  });

  it("starts a critical feat before a non-critical fix", () => {
    const cards = [
      card({ id: "F-1", type: "fix", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "F-2", priorityCritical: true, version: "v3", createdAt: "2026-01-09T00:00:00Z" }),
    ];
    expect(readyQueue({ ...base, cards }).map((c) => c.id)).toEqual(["F-2", "F-1"]);
    expect(pickBatch({ ...base, cards }, 1).map((c) => c.id)).toEqual(["F-2"]);
  });

  it("starts a critical fix before a critical feat", () => {
    const cards = [
      card({ id: "G-1", priorityCritical: true, createdAt: "2026-01-01T00:00:00Z" }),
      card({
        id: "G-2",
        type: "fix",
        priorityCritical: true,
        version: "v3",
        createdAt: "2026-01-09T00:00:00Z",
      }),
    ];
    expect(pickBatch({ ...base, cards }, 1).map((c) => c.id)).toEqual(["G-2"]);
  });

  it("ranks a critical card of any type ahead of the critical path", () => {
    const cards = [
      card({ id: "H-1" }),
      card({ id: "H-2", status: "backlog", backlog: "near-term", dependsOn: ["H-1"] }),
      card({ id: "H-3", type: "chore", priorityCritical: true }),
    ];
    expect(readyQueue({ ...base, cards }).map((c) => c.id)).toEqual(["H-3", "H-1"]);
  });
});

describe("planBatch with critical cards", () => {
  it("still lets an aged card go first and hold its files (FIX-99)", () => {
    const cards = [
      card({ id: "K-1", writeScope: ["src/shared/**"], createdAt: "2026-01-09T00:00:00Z" }),
      card({ id: "K-2", writeScope: ["src/shared/**"], createdAt: "2026-01-01T00:00:00Z" }),
    ];
    const waited = new Map([["K-1", 3]]);
    const plan = planBatch({ ...base, cards, waited }, 2);
    expect(plan.picked.map((c) => c.id)).toEqual(["K-1"]);
    expect(plan.waiting.has("K-2")).toBe(true);
  });
});

describe("pickBatch", () => {
  it("picks only mutually independent cards, up to the slots", () => {
    const cards = [
      card({ id: "C-1", writeScope: ["src/auth/**"] }),
      card({ id: "C-2", writeScope: ["src/auth/reset/**"] }),
      card({ id: "C-3", writeScope: ["src/orders/**"] }),
      card({ id: "C-4", writeScope: ["src/prey/**"] }),
    ];
    const batch = pickBatch({ ...base, cards }, 5).map((c) => c.id);
    expect(batch).toContain("C-3");
    expect(batch).toContain("C-4");
    expect(batch.filter((id) => id === "C-1" || id === "C-2")).toHaveLength(1);
    expect(pickBatch({ ...base, cards }, 1)).toHaveLength(1);
  });

  it("respects scopes already leased by running cards", () => {
    const cards = [card({ id: "D-1", writeScope: ["src/auth/**"] })];
    expect(
      pickBatch({ ...base, cards, leased: [holder("X-1", [parseScope("src/**", "web")])] }, 3),
    ).toHaveLength(0);
  });
});

describe("refreshed write scopes (FIX-107)", () => {
  it("starts two Ready cards together once their refreshed scopes no longer overlap", async () => {
    const history = fakeHistory(
      {
        "src/shared.ts": { kind: "deleted" },
        "src/split.ts": { kind: "moved", to: ["src/split/a.ts", "src/split/b.ts"] },
      },
      ["brain/CHANGELOG.md"],
    );
    const cards = [
      card({ id: "E-1", writeScope: ["src/a/**", "brain/CHANGELOG.md", "src/shared.ts"] }),
      card({ id: "E-2", writeScope: ["src/b/**", "brain/CHANGELOG.md", "src/shared.ts"] }),
    ];
    expect(pickBatch({ ...base, cards }, 4)).toHaveLength(1);
    const refreshed = await Promise.all(
      cards.map(async (c) => ({
        ...c,
        writeScope: (await refreshScope(c.writeScope, c.repo, history)).scope,
      })),
    );
    expect(
      pickBatch({ ...base, cards: refreshed }, 4)
        .map((c) => c.id)
        .sort(),
    ).toEqual(["E-1", "E-2"]);
  });
});

describe("decideParallelism", () => {
  const limits = { maxAgents: 6, cpuLimit: 0.85, memoryLimit: 0.85, maxMergeQueue: 3, minFreeDiskGb: 5 };
  const calm = { cpu: 0.3, memory: 0.4, rateLimitedRecently: false, mergeQueue: 0 };

  it("runs every independent card when nothing is under pressure", () => {
    expect(decideParallelism(0, 5, calm, limits)).toEqual({ allowed: 5, limitedBy: null });
  });

  it("never exceeds the safety ceiling", () => {
    expect(decideParallelism(0, 40, calm, limits)).toEqual({ allowed: 6, limitedBy: "safety ceiling 6" });
  });

  it("stops starting new agents under CPU pressure without killing running ones", () => {
    const d = decideParallelism(3, 4, { ...calm, cpu: 0.9 }, limits);
    expect(d.allowed).toBe(3);
    expect(d.limitedBy).toContain("CPU");
  });

  it("starts no new card while the disk is under its free-space floor, without stopping running ones", () => {
    const d = decideParallelism(2, 4, { ...calm, freeDiskGb: 3.2 }, limits);
    expect(d).toEqual({ allowed: 2, limitedBy: "disk 3.2 GB free, under 5 GB" });
  });

  it("starts cards when the disk has room or its free space is unknown", () => {
    expect(decideParallelism(0, 2, { ...calm, freeDiskGb: 40 }, limits).allowed).toBe(2);
    expect(decideParallelism(0, 2, { ...calm, freeDiskGb: null }, limits).allowed).toBe(2);
  });

  it("halves on provider rate limits", () => {
    expect(decideParallelism(4, 2, { ...calm, rateLimitedRecently: true }, limits).allowed).toBe(2);
  });
});

describe("effectiveRisk", () => {
  it("raises boros cards touching sensitive areas to high", () => {
    const c = card({ id: "E-1", risk: "low", writeScope: ["apps/heart/src/scheduler/**"] });
    expect(effectiveRisk(c, "boros")).toBe("high");
    expect(effectiveRisk(c, "app")).toBe("low");
    expect(effectiveRisk(card({ id: "E-4", writeScope: ["guidelines/**"] }), "boros-prey")).toBe("high");
  });

  it("treats a broad scope that contains a sensitive area as high", () => {
    expect(effectiveRisk(card({ id: "E-2", writeScope: ["brain/**"] }), "boros")).toBe("high");
    expect(effectiveRisk(card({ id: "E-3", writeScope: ["apps/ui/**"] }), "boros")).toBe("low");
  });
});

describe("contracts", () => {
  it("are frozen once their producer is done, or when nothing open produces them", () => {
    const producer = card({ id: "API-1", produces: ["contract:auth@v1"] });
    const consumer = card({ id: "WEB-1", consumes: ["contract:auth@v1", "contract:legacy@v1"] });
    expect([...frozenContracts([producer, consumer])]).toEqual(["contract:legacy@v1"]);
    expect(frozenContracts([{ ...producer, status: "done" }, consumer]).has("contract:auth@v1")).toBe(true);
  });
});

describe("blockers", () => {
  const blocked = (c: Card, all: Card[]) =>
    blockers(c, new Map(all.map((x) => [x.id, x])), frozenContracts(all));

  it("names each dependency that is not done, with its status", () => {
    const dep = card({ id: "A-1", status: "cancelled" });
    const wip = card({ id: "A-2", status: "in_progress" });
    const c = card({ id: "A-3", dependsOn: ["A-1", "A-2", "A-9"] });
    expect(blocked(c, [dep, wip, c])).toEqual(["A-1 (cancelled)", "A-2 (in_progress)", "A-9 (no such card)"]);
  });

  it("names a contract that is not frozen yet", () => {
    const producer = card({ id: "B-1", produces: ["contract:x"] });
    const c = card({ id: "B-2", consumes: ["contract:x"] });
    expect(blocked(c, [producer, c])).toEqual(["contract contract:x (produced by an unfinished card)"]);
  });

  it("is empty for a card that can start", () => {
    const done = card({ id: "C-1", status: "done" });
    const c = card({ id: "C-2", dependsOn: ["C-1"] });
    expect(blocked(c, [done, c])).toEqual([]);
  });
});

describe("consumed contracts nobody produces (FIX-13)", () => {
  it("lists the contracts unfinished and done cards produce, never a cancelled card's", () => {
    const cards = [
      card({ id: "C-1", status: "done", produces: ["contract:b@v1"] }),
      card({ id: "C-2", produces: ["contract:a@v1", "contract:b@v1"] }),
      card({ id: "C-3", status: "cancelled", produces: ["contract:gone@v1"] }),
    ];
    expect(producedContracts(cards)).toEqual(["contract:a@v1", "contract:b@v1"]);
  });

  it("names only the unfinished cards whose consumes nobody produces", () => {
    const cards = [
      card({ id: "C-1", produces: ["contract:a@v1"] }),
      card({ id: "C-2", consumes: ["contract:a@v1"] }),
      card({ id: "C-3", consumes: ["contract:a@v1", "the API from C-1"] }),
      card({ id: "C-4", status: "done", consumes: ["old"] }),
    ];
    expect([...unproducedContracts(cards)]).toEqual([["C-3", ["the API from C-1"]]]);
  });

  it("rejects a consumes no card produces, naming the contracts that exist", () => {
    const existing = [card({ id: "C-1", produces: ["contract:a@v1"] })];
    const reason = unknownContracts(existing, [{ id: "C-2", consumes: ["contract:A"], produces: [] }]);
    expect(reason).toContain("C-2 consumes contract:A, which no unfinished or done card produces");
    expect(reason).toContain("(contract:a@v1)");
  });

  it("accepts a contract produced by a card of the same action", () => {
    const batch = [
      { id: "C-1", consumes: [], produces: ["contract:a@v1"] },
      { id: "C-2", consumes: ["contract:a@v1"], produces: [] },
    ];
    expect(unknownContracts([], batch)).toBeNull();
  });

  it("checks a changed card against its new produces, not its old ones", () => {
    const existing = [card({ id: "C-1", produces: ["contract:a@v1"] })];
    const changed = { id: "C-1", consumes: ["contract:a@v1"], produces: [] };
    expect(unknownContracts(existing, [changed])).toContain("C-1 consumes contract:a@v1");
  });
});

describe("reservations that cannot clear (FIX-110)", () => {
  // X-1 runs on src/a.ts; OLD-1, aged, waits for it and reserves src/b.ts too; NEW-1 wants src/b.ts.
  const board = () => {
    const cards = [
      card({ id: "OLD-1", writeScope: ["src/a.ts", "src/b.ts"] }),
      card({ id: "NEW-1", writeScope: ["src/b.ts"] }),
    ];
    return {
      cards,
      frozenContracts: new Set<string>(),
      leased: [holder("X-1", [parseScope("src/a.ts", "web")])],
      waited: new Map([["OLD-1", 3]]),
    };
  };

  it("holds the files for the aged card while what it waits for can end", () => {
    const plan = planBatch(board(), 4);
    expect(plan.picked.map((c) => c.id)).toEqual([]);
    expect(plan.reserved.get("NEW-1")).toMatchObject({ by: "OLD-1", until: "X-1" });
    expect(plan.reserving).toEqual(new Set(["OLD-1"]));
    expect(plan.broken).toEqual([]);
  });

  it("breaks the cycle when what the aged card waits for waits on the card held back", () => {
    const plan = planBatch(
      {
        ...board(),
        waitsOn: new Map([
          ["X-1", ["FIX-9"]],
          ["FIX-9", ["NEW-1"]],
        ]),
      },
      4,
    );
    expect(plan.picked.map((c) => c.id)).toEqual(["NEW-1"]);
    expect(plan.broken).toEqual([{ by: "OLD-1", card: "NEW-1", until: "X-1" }]);
  });

  it("reserves only the files an aged card's globs can match, never their whole folder (FIX-150)", () => {
    const cards = [
      card({ id: "OLD-1", writeScope: ["src/a.ts", "src/b*.test.ts"] }),
      card({ id: "NEW-1", writeScope: ["src/c.ts"] }),
      card({ id: "NEW-2", writeScope: ["src/b-levels.test.ts"] }),
    ];
    const plan = planBatch({ ...board(), cards }, 4);
    expect(plan.picked.map((c) => c.id)).toEqual(["NEW-1"]);
    expect(plan.reserved.get("NEW-2")).toMatchObject({ by: "OLD-1", until: "X-1" });
    expect(plan.reserved.has("NEW-1")).toBe(false);
  });

  it("lets other cards take the files of a released reservation, the aged card still first", () => {
    const plan = planBatch({ ...board(), released: new Set(["OLD-1"]) }, 4);
    expect(plan.picked.map((c) => c.id)).toEqual(["NEW-1"]);
    expect(plan.reserving).toEqual(new Set());
    expect(plan.waiting.get("OLD-1")).toBeDefined();
  });
});
