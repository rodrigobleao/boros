import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  type ConcurrencyRules,
  concurrencyRules,
  exclusiveFilesIn,
  type Holder,
  overlapKind,
  STRICT_RULES,
  symbolsOf,
  within,
} from "./concurrency";
import { parseScope } from "./scope";
import { AGED_ROUNDS, frozenContracts, holder, planBatch, scopesOf } from "./select";
import { ScopeWaits } from "./waits";

let n = 0;
function card(p: Partial<Card> & { id: string }): Card {
  n++;
  return {
    title: p.id,
    project: "boros",
    repo: "boros",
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
    createdAt: `2026-12-01T00:${String(n % 60).padStart(2, "0")}:00Z`,
    ...p,
  };
}

/** The tracked migration files of the repository the test cards live in. */
const MIGRATIONS = new Map([["boros", ["apps/heart/src/db/migrations.ts", "api/migrations/0001.sql"]]]);
const rules = (over: Partial<{ mergeablePaths: string[]; exclusivePaths: string[] }> = {}, shared = 2) =>
  concurrencyRules({ mergeablePaths: [], exclusivePaths: [], ...over }, shared, MIGRATIONS);
const scope = (glob: string) => parseScope(glob, "boros");
const as = (c: Card): Holder => holder(c.id, scopesOf(c), c);
const running = (c: Card): Holder => as({ ...c, status: "in_progress" });
const plan = (
  cards: Card[],
  leased: Holder[],
  r: ConcurrencyRules,
  slots = 6,
  waited = new Map<string, number>(),
) => planBatch({ cards, frozenContracts: frozenContracts(cards), leased, rules: r, waited }, slots);
const kind = (a: Card, b: Card, r: ConcurrencyRules) =>
  overlapKind(scopesOf(a)[0] ?? scope(""), scopesOf(b)[0] ?? scope(""), as(a), as(b), r).kind;

describe("which overlaps block (FIX-87)", () => {
  it("never blocks on lockfiles, changelogs or scheduler.mergeablePaths", () => {
    const r = rules({ mergeablePaths: ["docs/glossary.md"] });
    for (const glob of [
      "pnpm-lock.yaml",
      "apps/ui/package-lock.json",
      "brain/CHANGELOG.md",
      "brain/changelog.d/**",
      "docs/glossary.md",
    ]) {
      const a = card({ id: "A-1", writeScope: [glob] });
      const b = card({ id: "B-1", writeScope: [glob] });
      expect([glob, kind(a, b, r)]).toEqual([glob, "none"]);
    }
  });

  it("shares an ordinary file", () => {
    const a = card({ id: "A-1", writeScope: ["apps/heart/src/heart.ts"] });
    const b = card({ id: "B-1", writeScope: ["apps/heart/src/**"] });
    expect(kind(a, b, rules())).toBe("shared");
  });

  it("locks migrations and scheduler.exclusivePaths", () => {
    const r = rules({ exclusivePaths: ["brain/defaults.yaml"] });
    const pairs: Array<[string, string]> = [
      ["apps/heart/src/db/migrations.ts", "apps/heart/src/**"],
      ["api/migrations/**", "api/migrations/0003.sql"],
      ["brain/defaults.yaml", "brain/defaults.yaml"],
    ];
    for (const [x, y] of pairs)
      expect(kind(card({ id: "A-1", writeScope: [x] }), card({ id: "B-1", writeScope: [y] }), r)).toBe(
        "lock",
      );
  });

  it("locks two folder scopes that both hold a migration, and shares folders that hold none", () => {
    const broad = card({ id: "A-1", writeScope: ["apps/heart/src/**"] });
    const db = card({ id: "B-1", writeScope: ["apps/heart/src/db/**"] });
    const scheduler = card({ id: "C-1", writeScope: ["apps/heart/src/scheduler/**"] });
    expect(kind(broad, db, rules())).toBe("lock");
    expect(kind(broad, broad, rules())).toBe("lock");
    expect(kind(broad, scheduler, rules())).toBe("shared");
  });

  it("locks folder overlaps when the repository's files are unknown", () => {
    const unknown = concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, 2);
    const broad = card({ id: "A-1", writeScope: ["apps/heart/src/**"] });
    const scheduler = card({ id: "C-1", writeScope: ["apps/heart/src/scheduler/**"] });
    const file = card({ id: "D-1", writeScope: ["apps/heart/src/heart.ts"] });
    expect(kind(broad, scheduler, unknown)).toBe("lock");
    expect(kind(broad, file, unknown)).toBe("shared");
  });

  it("finds a scheduler.exclusivePaths file inside a folder scope", () => {
    const r = concurrencyRules(
      { mergeablePaths: [], exclusivePaths: ["**/schema.prisma"] },
      2,
      new Map([
        ["boros", exclusiveFilesIn(["api/prisma/schema.prisma", "api/src/a.ts"], ["**/schema.prisma"])],
      ]),
    );
    expect(
      kind(
        card({ id: "A-1", writeScope: ["api/**"] }),
        card({ id: "B-1", writeScope: ["api/prisma/**"] }),
        r,
      ),
    ).toBe("lock");
    expect(
      kind(card({ id: "A-1", writeScope: ["api/**"] }), card({ id: "B-1", writeScope: ["api/src/**"] }), r),
    ).toBe("shared");
  });

  it("locks a refactor, which may move or split the files", () => {
    const a = card({ id: "A-1", type: "refactor", writeScope: ["apps/heart/src/heart.ts"] });
    const b = card({ id: "B-1", writeScope: ["apps/heart/src/heart.ts"] });
    expect(kind(a, b, rules())).toBe("lock");
    expect(kind(b, a, rules())).toBe("lock");
  });

  it("locks two cards whose plans name the same symbol", () => {
    const a = card({
      id: "A-1",
      writeScope: ["src/x.ts"],
      description: "Rework `pickBatch` and `heart.ts`.",
    });
    const b = card({ id: "B-1", writeScope: ["src/x.ts"], acceptance: ["`pickBatch()` keeps its order"] });
    const c = card({
      id: "C-1",
      writeScope: ["src/x.ts"],
      description: "Touch `heart.ts`, `done` and `scheduler.maxAgents`.",
    });
    expect(kind(a, b, rules())).toBe("lock");
    expect(kind(a, c, rules())).toBe("shared");
    expect([...symbolsOf(a)]).toEqual(["pickBatch"]);
    expect([...symbolsOf(c)]).toEqual([]);
  });

  it("locks any overlap under the strict rules, as before FIX-87", () => {
    const a = card({ id: "A-1", writeScope: ["pnpm-lock.yaml"] });
    expect(kind(a, a, STRICT_RULES)).toBe("lock");
  });

  it("tells a folder scope inside a glob from one that only contains it", () => {
    expect(within(scope("brain/changelog.d/**"), ["**/changelog.d/**"])).toBe(true);
    expect(within(scope("brain/**"), ["**/changelog.d/**"])).toBe(false);
    expect(within(scope("CHANGELOG.md"), ["**/CHANGELOG.md"])).toBe(true);
  });
});

describe("planBatch with shared files (FIX-87)", () => {
  it("starts cards that only share lockfiles and changelogs with running cards", () => {
    const a = card({ id: "A-1", writeScope: ["src/a/**", "pnpm-lock.yaml", "CHANGELOG.md"] });
    const b = card({ id: "B-1", writeScope: ["src/b/**", "pnpm-lock.yaml", "CHANGELOG.md"] });
    const c = card({ id: "C-1", writeScope: ["src/c/**", "pnpm-lock.yaml", "CHANGELOG.md"] });
    expect(plan([b, c], [running(a)], rules(), 6).picked.map((x) => x.id)).toEqual(["B-1", "C-1"]);
  });

  it("lets up to sharedFileConcurrency cards write a file, and says why the next one waits", () => {
    const a = card({ id: "A-1", writeScope: ["src/heart.ts"] });
    const b = card({ id: "B-1", writeScope: ["src/heart.ts", "src/b/**"] });
    const c = card({ id: "C-1", writeScope: ["src/**"] });
    const d = card({ id: "D-1", writeScope: ["src/d/**"] });
    const p = plan([b, c, d], [running(a)], rules(), 6);
    expect(p.picked.map((x) => x.id)).toEqual(["B-1", "D-1"]);
    expect(p.waiting.get("C-1")).toBe(
      "2 cards already write src/heart.ts (A-1, B-1), the limit of scheduler.sharedFileConcurrency (2)",
    );
    const three = plan([b, c, d], [running(a)], rules({}, 3), 6);
    expect(three.picked.map((x) => x.id)).toEqual(["B-1", "C-1", "D-1"]);
  });

  it("names the running card and the reason for a lock", () => {
    const a = card({ id: "A-1", writeScope: ["db/migrations/**"] });
    const b = card({ id: "B-1", writeScope: ["db/migrations/0002.sql"] });
    expect(plan([b], [running(a)], rules()).waiting.get("B-1")).toBe(
      "it must not share db/migrations/0002.sql with A-1: exclusive path",
    );
  });

  it("moves a card that waited more than two rounds ahead of later cards that would take the same file", () => {
    const a = card({ id: "A-1", writeScope: ["src/heart.ts"] });
    const old = card({
      id: "OLD-1",
      writeScope: ["src/heart.ts", "src/old/**"],
      createdAt: "2026-12-05T00:00:00Z",
    });
    const young = card({ id: "NEW-1", writeScope: ["src/heart.ts"], createdAt: "2026-12-01T00:00:00Z" });
    const other = card({ id: "OTHER-1", writeScope: ["src/other/**"], createdAt: "2026-12-06T00:00:00Z" });
    const r = rules();
    // The younger card is first in the queue (oldest first): it takes the second place on heart.ts.
    const first = plan([old, young, other], [running(a)], r, 1);
    expect(first.picked.map((x) => x.id)).toEqual(["NEW-1"]);
    // A third card on heart.ts would be over the limit: OLD-1 waits for it round after round.
    const b = card({ id: "B-1", writeScope: ["src/heart.ts"] });
    const waits = new ScopeWaits();
    for (let round = 0; round <= AGED_ROUNDS; round++)
      waits.round("boros", plan([old, other], [running(a), running(b)], r, 6).waiting);
    expect(waits.waited("boros").get("OLD-1")).toBe(AGED_ROUNDS + 1);
    expect(waits.reason("boros", "OLD-1")).toContain("(waited 3 rounds)");
    // While heart.ts is full, both wait; unrelated cards still start.
    const aged = plan([old, young, other], [running(a), running(b)], r, 6, waits.waited("boros"));
    expect(aged.picked.map((x) => x.id)).toEqual(["OTHER-1"]);
    // Once a place frees up on heart.ts, the aged card takes it before the younger one.
    const freed = plan([old, young, other], [running(a)], r, 6, waits.waited("boros"));
    expect(freed.picked.map((x) => x.id)).toEqual(["OLD-1", "OTHER-1"]);
    expect(freed.waiting.get("NEW-1")).toContain("2 cards already write src/heart.ts (A-1, OLD-1)");
  });

  it("holds the file an aged card waits for, so a later card that could share it waits behind it", () => {
    const x = card({ id: "X-1", writeScope: ["src/heart.ts"], description: "Rework `mergeLock`." });
    const old = card({ id: "OLD-1", writeScope: ["src/heart.ts"], description: "Call `mergeLock` twice." });
    const young = card({ id: "NEW-1", writeScope: ["src/heart.ts"] });
    const waited = new Map([["OLD-1", AGED_ROUNDS + 1]]);
    const p = plan([old, young], [running(x)], rules(), 6, waited);
    expect(p.picked).toEqual([]);
    expect(p.waiting.get("OLD-1")).toContain("both plans name `mergeLock`");
    expect(p.waiting.get("NEW-1")).toBe("OLD-1 waited 3 rounds for src/heart.ts and goes first");
    // Not aged yet, the later card shares the file at once.
    expect(plan([old, young], [running(x)], rules(), 6).picked.map((c) => c.id)).toEqual(["NEW-1"]);
  });
});

describe("the 2026-12-08 board (FIX-87)", () => {
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "../../test/fixtures/scheduler/2026-12-08.json"), "utf8"),
  ) as { maxAgents: number; cards: Array<Partial<Card> & { id: string }> };
  const cards = fixture.cards.map((c) => card(c));
  const leased = cards.filter((c) => c.status !== "ready").map(as);
  const ready = cards.filter((c) => c.status === "ready");
  const free = fixture.maxAgents - leased.length;
  const defaults = rules();

  it("is FIX-59 and HEART-30 running with 51 cards ready", () => {
    expect(leased.map((h) => h.id)).toEqual(["FIX-59", "HEART-30"]);
    expect(ready).toHaveLength(51);
  });

  it("fills every free slot with cards that only share never-lock files or files under the limit", () => {
    const before = plan(cards, leased, STRICT_RULES, free).picked;
    const after = plan(cards, leased, defaults, free).picked;
    // The parallelism before and after, for the pull request.
    console.info(
      `2026-12-08 fixture: ${leased.length + before.length} cards running before FIX-87 (${before.map((c) => c.id).join(", ") || "none started"}), ${leased.length + after.length} after (${after.map((c) => c.id).join(", ")})`,
    );
    expect(after).toHaveLength(free);
    expect(before).toEqual([]);
    const holders = [...leased];
    for (const c of after) {
      const me = as(c);
      for (const h of holders)
        for (const s of me.scopes)
          for (const t of h.scopes) expect(overlapKind(s, t, me, h, defaults).kind).not.toBe("lock");
      holders.push(me);
    }
    // No file is written by more cards than the limit.
    const regions = holders.flatMap((h) => h.scopes);
    for (const r of regions) {
      if (within(r, defaults.mergeable)) continue;
      const on = holders.filter((h) =>
        h.scopes.some((s) => overlapKind(r, s, h, h, { ...defaults, shared: 2 }).kind !== "none"),
      );
      expect([r.glob, on.length <= defaults.shared]).toEqual([r.glob, true]);
    }
  });

  it("still holds back the refactor, the second migration and the card naming the same symbol", () => {
    const p = plan(cards, leased, defaults, 51);
    expect(p.waiting.get("HEART-106")).toContain("refactor");
    const migrations = ["HEART-112", "HEART-113"].filter((id) =>
      p.waiting.get(id)?.includes("exclusive path"),
    );
    expect(migrations).toHaveLength(1);
    expect([p.waiting.get("FIX-57"), p.waiting.get("HEART-130")].join(" ")).toContain("`mergeLock`");
  });
});
