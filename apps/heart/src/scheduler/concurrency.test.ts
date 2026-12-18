import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Card, type CardPhase, SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { assembleDefaults } from "../settings/defaults-loader";
import {
  type ConcurrencyRules,
  concurrencyRules,
  exclusiveFilesIn,
  type Holder,
  holderInPhase,
  overlapKind,
  restructuresOf,
  STRICT_RULES,
  symbolsOf,
  within,
  writesInPhase,
} from "./concurrency";
import { parseScope, scopesOverlap } from "./scope";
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
    expect(p.waiting.get("NEW-1")).toBe(
      "src/heart.ts is reserved for OLD-1 until X-1 ends (OLD-1 waited 3 rounds)",
    );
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
    // HEART-106 splits heart.ts (HEART-169): both cards on heart.ts wait for it first.
    for (const id of ["FIX-57", "HEART-130"])
      expect(p.waiting.get(id)).toContain("HEART-106 moves, splits or deletes apps/heart/src/heart.ts");
    // Without it, the two still lock on the symbol both plans name.
    const rest = plan(
      cards.filter((c) => c.id !== "HEART-106"),
      leased,
      defaults,
      51,
    );
    expect([rest.waiting.get("FIX-57"), rest.waiting.get("HEART-130")].join(" ")).toContain("`mergeLock`");
  });
});

describe("reservations for a card that waits for exclusive files (FIX-99)", () => {
  type Template = { prefix: string; type: Card["type"]; writeScope: string[] };
  const fixture = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../test/fixtures/scheduler/2026-12-09-heart-106.json"),
      "utf8",
    ),
  ) as {
    maxAgents: number;
    rounds: number;
    runRounds: number;
    holderEndsAt: number;
    waiting: Partial<Card> & { id: string };
    holder: Partial<Card> & { id: string };
    stream: Template[];
    unrelated: Template[];
  };

  interface Round {
    round: number;
    started: string[];
    waiting: Map<string, string>;
  }

  /**
   * The heart's rounds on the fixture board: each round the cards whose run is over end, the batch is planned with
   * the rounds each card waited, the picked cards start (running `runRounds` rounds) and the waiting cards age. One
   * card of each stream template is always Ready. Stops when the waiting card starts.
   */
  function simulate(rounds: number): { startedAt: number | null; log: Round[] } {
    const r = rules();
    const waiting = card({ ...fixture.waiting, status: "ready" });
    const running = new Map<string, { card: Card; endsAt: number }>([
      [
        fixture.holder.id,
        { card: card({ ...fixture.holder, status: "in_progress" }), endsAt: fixture.holderEndsAt },
      ],
    ]);
    let ready: Card[] = [waiting];
    const waits = new ScopeWaits();
    const log: Round[] = [];
    let serial = 0;
    for (let round = 1; round <= rounds; round++) {
      for (const [id, run] of running) if (run.endsAt <= round) running.delete(id);
      for (const t of [...fixture.stream, ...fixture.unrelated])
        if (!ready.some((c) => c.id.startsWith(`${t.prefix}-`))) {
          serial++;
          const id = `${t.prefix}-${serial}`;
          ready.push(
            card({
              id,
              type: t.type,
              writeScope: t.writeScope.map((w) => w.replace("{id}", id)),
              createdAt: new Date(Date.UTC(2026, 11, 6) + serial * 60_000).toISOString(),
            }),
          );
        }
      const leased = [...running.values()].map((x) => as(x.card));
      const plan = planBatch(
        { cards: ready, frozenContracts: new Set(), leased, rules: r, waited: waits.waited("boros") },
        fixture.maxAgents - leased.length,
      );
      for (const c of plan.picked)
        running.set(c.id, { card: { ...c, status: "in_progress" }, endsAt: round + fixture.runRounds });
      const started = plan.picked.map((c) => c.id);
      ready = ready.filter((c) => !started.includes(c.id));
      waits.round("boros", plan.waiting);
      log.push({ round, started, waiting: plan.waiting });
      if (started.includes(waiting.id)) return { startedAt: round, log };
    }
    return { startedAt: null, log };
  }

  const touchesWaiting = (id: string) => {
    const scopes = scopesOf(card(fixture.waiting));
    const t = [...fixture.stream, ...fixture.unrelated].find((x) => id.startsWith(`${x.prefix}-`));
    return (t?.writeScope ?? []).some((w) => scopes.some((s) => scopesOverlap(s, scope(w))));
  };

  it(`starts ${fixture.waiting.id} once ${fixture.holder.id} ends instead of starving it for ${fixture.rounds} rounds`, () => {
    const { startedAt, log } = simulate(fixture.rounds);
    expect(startedAt).not.toBeNull();
    // Aged after AGED_ROUNDS rounds, it starts once the holder and the fixes that took its files before it aged end.
    expect(startedAt).toBeLessThanOrEqual(fixture.holderEndsAt + fixture.runRounds + 1);
    // From the round it aged, no card touching any file of its scope started.
    for (const r of log.filter((x) => x.round > AGED_ROUNDS + 1 && x.round < (startedAt ?? 0)))
      expect([r.round, r.started.filter((id) => touchesWaiting(id))]).toEqual([r.round, []]);
  });

  it("names the reservation and the card it waits for in the waiting cards' reasons", () => {
    const { log } = simulate(fixture.holderEndsAt - 1);
    const last = log.at(-1);
    const reasons = [...(last?.waiting.values() ?? [])];
    expect(
      reasons.some((why) =>
        why.includes(`reserved for ${fixture.waiting.id} until ${fixture.holder.id} ends`),
      ),
    ).toBe(true);
  });

  it("keeps filling free slots with cards that touch no reserved file", () => {
    const { startedAt, log } = simulate(fixture.rounds);
    const unrelated = fixture.unrelated.map((t) => `${t.prefix}-`);
    for (const r of log.filter((x) => x.round < (startedAt ?? 0)))
      expect([r.round, r.started.some((id) => unrelated.some((p) => id.startsWith(p)))]).toEqual([
        r.round,
        true,
      ]);
  });

  it("starts two aged exclusive cards on overlapping files in priority order, without deadlock", () => {
    const x = card({ id: "X-1", writeScope: ["src/heart.ts"], status: "in_progress" });
    const first = card({
      id: "A-1",
      type: "refactor",
      writeScope: ["src/heart.ts", "src/a.ts"],
      createdAt: "2026-12-01T00:00:00Z",
    });
    const second = card({
      id: "B-1",
      type: "refactor",
      writeScope: ["src/a.ts", "src/b.ts"],
      createdAt: "2026-12-02T00:00:00Z",
    });
    const later = card({ id: "C-1", writeScope: ["src/b.ts"], createdAt: "2026-12-03T00:00:00Z" });
    const waited = new Map([
      ["A-1", AGED_ROUNDS + 1],
      ["B-1", AGED_ROUNDS + 1],
    ]);
    // A-1 waits for X-1; B-1 waits behind A-1's reservation and, not next for its files, holds none (HEART-160):
    // C-1 takes src/b.ts meanwhile.
    const held = plan([first, second, later], [as(x)], rules(), 6, waited);
    expect(held.picked.map((c) => c.id)).toEqual(["C-1"]);
    expect(held.waiting.get("B-1")).toBe("src/a.ts is reserved for A-1 until X-1 ends (A-1 waited 3 rounds)");
    expect(held.reserving).toEqual(new Set(["A-1"]));
    // X-1 ends: A-1 starts first; B-1, now next for its files, waits for it and holds src/b.ts against C-1.
    const next = plan([first, second, later], [], rules(), 6, waited);
    expect(next.picked.map((c) => c.id)).toEqual(["A-1"]);
    expect(next.waiting.get("C-1")).toBe("src/b.ts is reserved for B-1 until A-1 ends (B-1 waited 3 rounds)");
    // A-1 ends: B-1 starts before C-1.
    const last = plan([second, later], [], rules(), 6, waited);
    expect(last.picked.map((c) => c.id)).toEqual(["B-1"]);
  });

  it("holds the reservation when only a later card may be picked, and says which reservation stops it", () => {
    const x = card({ id: "X-1", writeScope: ["src/heart.ts"], status: "in_progress" });
    const old = card({ id: "OLD-1", type: "refactor", writeScope: ["src/heart.ts", "src/runner.ts"] });
    const young = card({ id: "NEW-1", writeScope: ["src/runner.ts"] });
    const waited = new Map([["OLD-1", AGED_ROUNDS + 1]]);
    const input = {
      cards: [old, young],
      frozenContracts: new Set<string>(),
      leased: [as(x)],
      rules: rules(),
      waited,
    };
    const p = planBatch(
      input,
      1,
      () => true,
      (c) => c.id === "NEW-1",
    );
    expect(p.picked).toEqual([]);
    expect(p.reserved.get("NEW-1")).toMatchObject({ by: "OLD-1", until: "X-1" });
    // The holder ended: the aged card could start, and a path that wants only the later card still leaves it its files.
    const freed = planBatch(
      { ...input, leased: [] },
      1,
      () => true,
      (c) => c.id === "NEW-1",
    );
    expect(freed.picked).toEqual([]);
    expect(freed.waiting.get("NEW-1")).toBe(
      "src/runner.ts is reserved for OLD-1, which starts first (OLD-1 waited 3 rounds)",
    );
    // Not aged, nothing is reserved: the later card starts.
    expect(
      planBatch(
        { ...input, waited: new Map() },
        1,
        () => true,
        (c) => c.id === "NEW-1",
      ).picked.map((c) => c.id),
    ).toEqual(["NEW-1"]);
  });
});

describe("cards that add migrations (FIX-108)", () => {
  /** The repository's tracked migrations: a registry next to a folder of numbered files. */
  const files = new Map([
    [
      "boros",
      [
        "apps/heart/src/db/migrations.ts",
        "apps/heart/src/db/migrations/0001-initial-schema.ts",
        "apps/heart/src/db/migrations/0019-window-capacity.ts",
        "apps/heart/src/db/migrations/migration.ts",
      ],
    ],
  ]);
  const strict = (shared = 1) => concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, shared, files);
  const adds = (id: string, migration: string) =>
    card({
      id,
      writeScope: ["apps/heart/src/db/migrations.ts", `apps/heart/src/db/migrations/${migration}`],
    });

  it("starts two cards that each add a migration and share no other file at once", () => {
    for (const [x, y] of [
      ["*-metrics.ts", "*-baseline.ts"],
      ["0020-metrics.ts", "0020-baseline.ts"],
      ["0020-metrics.ts", "*-baseline.ts"],
    ] as const) {
      const a = adds("A-1", x);
      const b = adds("B-1", y);
      expect([x, y, plan([a, b], [], strict()).picked.map((c) => c.id)]).toEqual([x, y, ["A-1", "B-1"]]);
      expect([x, y, plan([b], [running(a)], strict()).picked.map((c) => c.id)]).toEqual([x, y, ["B-1"]]);
    }
  });

  it("still locks a card that edits or deletes an existing migration", () => {
    const edits = card({
      id: "E-1",
      writeScope: ["apps/heart/src/db/migrations.ts", "apps/heart/src/db/migrations/0019-window-capacity.ts"],
    });
    const other = card({ id: "O-1", writeScope: ["apps/heart/src/db/migrations/0019-window-capacity.ts"] });
    expect(plan([adds("A-1", "*-metrics.ts")], [running(edits)], strict(3)).waiting.get("A-1")).toBe(
      "it must not share apps/heart/src/db/migrations/0019-window-capacity.ts with E-1: exclusive path",
    );
    expect(plan([other], [running(edits)], strict(3)).waiting.get("O-1")).toContain("exclusive path");
  });

  it("still locks a scope over the whole migrations folder", () => {
    const folder = card({ id: "F-1", writeScope: ["apps/heart/src/db/migrations/**"] });
    const db = card({ id: "D-1", writeScope: ["apps/heart/src/db/**"] });
    const a = adds("A-1", "*-metrics.ts");
    expect(plan([a], [running(folder)], strict(3)).waiting.get("A-1")).toContain("exclusive path");
    expect(plan([a], [running(db)], strict(3)).waiting.get("A-1")).toContain("exclusive path");
  });

  it("does not let two cards add a migration of the same name at once", () => {
    const a = adds("A-1", "*-metrics.ts");
    const b = adds("B-1", "0020-metrics.ts");
    expect(plan([b], [running(a)], strict()).waiting.get("B-1")).toContain("A-1");
  });

  it("keeps a scheduler.exclusivePaths file inside the migrations exclusive, tracked or not", () => {
    const r = concurrencyRules({ mergeablePaths: [], exclusivePaths: ["**/migrations/*-seed.ts"] }, 3, files);
    expect(
      plan([adds("B-1", "*-metrics.ts")], [running(adds("A-1", "0020-seed.ts"))], r).waiting.get("B-1"),
    ).toContain("exclusive path");
  });

  it("keeps migrations of another layout exclusive", () => {
    const django = new Map([["boros", ["app/migrations/0004_add_x.py"]]]);
    const r = concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, 3, django);
    const a = card({ id: "A-1", writeScope: ["app/migrations/0005_add_a.py"] });
    const b = card({ id: "B-1", writeScope: ["app/migrations/*_add_b.py"] });
    expect(plan([b], [running(a)], r).waiting.get("B-1")).toContain("exclusive path");
  });

  it("locks adding migrations when the repository's files are unknown", () => {
    const unknown = concurrencyRules({ mergeablePaths: [], exclusivePaths: [] }, 3);
    expect(
      plan([adds("B-1", "*-baseline.ts")], [running(adds("A-1", "*-metrics.ts"))], unknown).waiting.get(
        "B-1",
      ),
    ).toContain("exclusive path");
  });
});

describe("a card that moves, splits or deletes a file others write (HEART-169)", () => {
  const split = card({
    id: "DOCS-14",
    title: "Split docs/operations.md into one file per topic",
    writeScope: ["docs/operations.md", "docs/operations/**"],
  });
  const adds = (id: string) =>
    card({ id, title: `Add a section for ${id}`, writeScope: ["docs/operations.md", `src/${id}/**`] });

  it("reads the files a card's text says it moves, splits or deletes, by path or by name", () => {
    expect(restructuresOf(split)).toEqual([scope("docs/operations.md")]);
    const named = card({
      id: "A-1",
      writeScope: ["apps/heart/src/cli/index.ts", "apps/heart/src/cli/commands/**"],
      acceptance: ["Move the commands out of `index.ts` into apps/heart/src/cli/commands/run.ts."],
    });
    expect(restructuresOf(named)).toEqual([
      scope("apps/heart/src/cli/index.ts"),
      scope("apps/heart/src/cli/commands/run.ts"),
    ]);
    const deletes = card({
      id: "B-1",
      writeScope: ["src/**"],
      description: "Delete src/old.ts; it is dead code.",
    });
    expect(restructuresOf(deletes)).toEqual([scope("src/old.ts")]);
  });

  it("reads no restructure from a card that only edits, or names a file outside its write scope", () => {
    expect(restructuresOf(adds("HEART-155"))).toEqual([]);
    const outside = card({
      id: "C-1",
      writeScope: ["docs/operations/settings.md"],
      description: "DOCS-14 (splitting docs/operations.md) conflicted three times.",
    });
    expect(restructuresOf(outside)).toEqual([]);
  });

  it("locks the restructured file against a card that writes it, whichever card runs", () => {
    expect(kind(split, adds("HEART-155"), rules())).toBe("lock");
    expect(kind(adds("HEART-155"), split, rules())).toBe("lock");
  });

  it("makes a Ready card wait for a running card that splits its file, with that reason", () => {
    const p = plan([adds("HEART-155")], [running(split)], rules());
    expect(p.picked).toEqual([]);
    expect(p.waiting.get("HEART-155")).toBe(
      "it must not share docs/operations.md with DOCS-14: DOCS-14 moves, splits or deletes docs/operations.md, so it holds that file alone until it merges",
    );
    expect(p.blockedBy.get("HEART-155")).toEqual(["DOCS-14"]);
  });

  it("holds the file for a Ready card that splits it: others wait for it, even ahead of it in the queue", () => {
    const a = adds("HEART-155");
    const b = adds("HEART-160");
    // HEART-161 runs and writes the file: DOCS-14 waits for it, and nobody else takes the file meanwhile.
    const p = plan([a, b, split], [running(adds("HEART-161"))], rules());
    expect(p.picked).toEqual([]);
    expect(p.waiting.get("DOCS-14")).toContain("with HEART-161");
    for (const id of ["HEART-155", "HEART-160"]) {
      expect(p.waiting.get(id)).toBe(
        "it must not share docs/operations.md with DOCS-14: DOCS-14 moves, splits or deletes docs/operations.md, so it holds that file alone until it merges",
      );
      expect(p.blockedBy.get(id)).toEqual(["DOCS-14"]);
    }
    // Once the file is free, the splitting card starts alone on it.
    expect(plan([a, b, split], [], rules()).picked.map((c) => c.id)).toEqual(["DOCS-14"]);
  });

  it("never lets two Ready cards that each restructure a file the other writes wait for each other", () => {
    const a = card({
      id: "A-1",
      title: "Split docs/a.md into topics",
      writeScope: ["docs/a.md", "docs/b.md"],
    });
    const b = card({
      id: "B-1",
      title: "Move the intro from docs/b.md into docs/a.md",
      writeScope: ["docs/a.md", "docs/b.md"],
    });
    const p = plan([a, b], [], rules());
    // The first in the queue goes; the second waits for it, never the other way round too.
    expect(p.picked.map((c) => c.id)).toEqual(["A-1"]);
    expect(p.waiting.get("B-1")).toContain("it must not share docs/a.md with A-1");
    expect(p.blockedBy.get("B-1")).toEqual(["A-1"]);
    // With the first held by a running card, the second still waits for it rather than for itself.
    const held = plan([a, b], [running(card({ id: "X-1", writeScope: ["docs/a.md"] }))], rules());
    expect(held.picked).toEqual([]);
    expect(held.blockedBy.get("A-1")).toEqual(["X-1"]);
    expect(held.blockedBy.get("B-1")).toEqual(["X-1"]);
  });

  it("holds a file the card's branch was seen to move or delete", () => {
    const quiet = card({ id: "A-1", title: "Tidy the docs", writeScope: ["docs/**"] });
    const writer = adds("HEART-155");
    const cards = [writer];
    const input = {
      cards,
      frozenContracts: frozenContracts(cards),
      leased: [running(quiet)],
      rules: rules(),
    };
    expect(planBatch(input, 6).picked.map((c) => c.id)).toEqual(["HEART-155"]);
    const seen = planBatch({ ...input, restructures: new Map([["A-1", ["docs/operations.md"]]]) }, 6);
    expect(seen.picked).toEqual([]);
    expect(seen.waiting.get("HEART-155")).toContain("A-1 moves, splits or deletes docs/operations.md");
  });

  it("keeps scheduler.sharedFileConcurrency for every other shared path", () => {
    const other = (id: string) => card({ id, writeScope: ["docs/architecture.md", `src/${id}/**`] });
    // The splitting card also writes docs/architecture.md, which it does not restructure: that file stays shared.
    const wide = { ...split, writeScope: [...split.writeScope, "docs/architecture.md"] };
    const p = plan([other("B-1"), other("C-1")], [running(wide)], rules());
    expect(p.picked.map((c) => c.id)).toEqual(["B-1"]);
    expect(p.waiting.get("C-1")).toBe(
      "2 cards already write docs/architecture.md (DOCS-14, B-1), the limit of scheduler.sharedFileConcurrency (2)",
    );
    expect(kind(other("B-1"), other("C-1"), rules())).toBe("shared");
  });
});

describe("cards that add settings sections (HEART-175)", () => {
  const brainDir = join(import.meta.dirname, "../../../../brain");
  /** The scheduler settings boros ships (brain/defaults.d/scheduler.yaml). */
  const shipped = SettingsSchema.shape.scheduler.parse(
    assembleDefaults(join(brainDir, "defaults.d")).scheduler,
  );
  const section = (id: string, name: string) =>
    card({
      id,
      title: `Add the ${name} settings section`,
      writeScope: [
        `packages/shared/src/settings/${name}.ts`,
        "packages/shared/src/settings.ts",
        `brain/defaults.d/${name}.yaml`,
        "brain/defaults.yaml",
      ],
      acceptance: [`\`SettingsSchema\` has the ${name} section, listed in \`SETTINGS_SECTIONS\``],
    });

  it("runs two cards that add different section files at once, even when no file may be shared", () => {
    const a = section("A-1", "alpha");
    const b = section("B-1", "beta");
    const strict = concurrencyRules(shipped, 1, MIGRATIONS);
    expect(plan([a, b], [], strict).picked.map((x) => x.id)).toEqual(["A-1", "B-1"]);
    expect(plan([b], [running(a)], strict).waiting.get("B-1")).toBeUndefined();
    expect(plan([b], [running(a)], strict).picked.map((x) => x.id)).toEqual(["B-1"]);
  });

  it("still makes two cards that write the same section file wait", () => {
    const a = section("A-1", "alpha");
    const b = card({ ...section("B-1", "alpha"), title: "Change the alpha settings section" });
    const strict = concurrencyRules(shipped, 1, MIGRATIONS);
    expect(plan([b], [running(a)], strict).picked).toEqual([]);
  });

  it("applies a <repo>:<glob> mergeable path in that repository only", () => {
    const r = rules({ mergeablePaths: ["boros:packages/shared/src/settings.ts"] }, 1);
    const inBoros = (id: string) => card({ id, writeScope: ["packages/shared/src/settings.ts"] });
    const inOther = (id: string) =>
      card({ id, repo: "other", writeScope: ["packages/shared/src/settings.ts"] });
    expect(kind(inBoros("A-1"), inBoros("B-1"), r)).toBe("none");
    expect(kind(inOther("A-1"), inOther("B-1"), r)).toBe("lock");
  });
});

describe("shared files count only cards writing, and docs have their own limit (boros#1426)", () => {
  const brainDir = join(import.meta.dirname, "../../../../brain");
  /** The scheduler settings boros ships (brain/defaults.d/scheduler.yaml). */
  const shipped = SettingsSchema.shape.scheduler.parse(
    assembleDefaults(join(brainDir, "defaults.d")).scheduler,
  );
  const shippedRules = (shared = shipped.sharedFileConcurrency) =>
    concurrencyRules(shipped, shared, MIGRATIONS);
  const phase = (open: CardPhase[], quotaPaused?: CardPhase) => ({
    open: new Set(open),
    ...(quotaPaused ? { quotaPaused } : {}),
  });
  /** A leased card in its status and phases, as the heart reads it (holderInPhase). */
  const inPhase = (c: Card, status: Card["status"], open: CardPhase[], quotaPaused?: CardPhase): Holder =>
    holderInPhase(as({ ...c, status }), status, phase(open, quotaPaused));
  /** A running card in a phase that only waits: the merge. */
  const waiting = (c: Card): Holder => inPhase(c, "merging", ["merge"]);
  const writer = (id: string, file: string) => card({ id, writeScope: [file, `src/${id}/**`] });

  it("tells a card that only waits from one that writes by its status and open phases", () => {
    expect(writesInPhase("in_progress", phase(["ci"]))).toBe(false);
    expect(writesInPhase("merging", phase(["merge"]))).toBe(false);
    expect(writesInPhase("review", phase([]))).toBe(false);
    expect(writesInPhase("awaiting_approval", phase([]))).toBe(false);
    expect(writesInPhase("in_progress", phase(["review"]))).toBe(false);
    // A reviewer waiting for its quota reset: the pause ended the review phase, and nothing writes.
    expect(writesInPhase("review", phase(["quota"], "review"))).toBe(false);
    // A fix turn, the fang at work or a quota pause of the fang all write, whatever the status says.
    expect(writesInPhase("review", phase(["review", "fix"]))).toBe(true);
    expect(writesInPhase("in_progress", phase(["fang"]))).toBe(true);
    expect(writesInPhase("in_progress", phase(["quota"], "fang"))).toBe(true);
    expect(writesInPhase("review", phase(["quota"], "fix"))).toBe(true);
    expect(writesInPhase("in_progress", phase(["quota"]))).toBe(true);
    expect(writesInPhase("in_progress", phase([]))).toBe(true);
    expect(writesInPhase(undefined, phase([]))).toBe(true);
  });

  it("never counts cards in the ci, merge or review-wait phases toward scheduler.sharedFileConcurrency", () => {
    // On 2026-12-18 boros#1421 waited 178 rounds for docs/architecture.md behind two cards looping in merge.
    const on = (id: string) => card({ id, writeScope: ["src/heart.ts"] });
    const next = writer("C-1", "src/heart.ts");
    const pairs: [string, Holder[]][] = [
      ["merge", [inPhase(on("A-1"), "merging", ["merge"]), inPhase(on("B-1"), "merging", ["merge"])]],
      ["ci", [inPhase(on("A-1"), "in_progress", ["ci"]), inPhase(on("B-1"), "in_progress", ["ci"])]],
      ["review wait", [inPhase(on("A-1"), "review", []), inPhase(on("B-1"), "review", ["quota"], "review")]],
    ];
    for (const [what, holders] of pairs) {
      const p = plan([next], holders, rules());
      expect([what, p.picked.map((c) => c.id), p.waiting.get("C-1")]).toEqual([what, ["C-1"], undefined]);
      // Even with the limit lowered to 1, a card that only waits makes no other card wait for a shared file.
      expect([what, plan([next], holders, rules({}, 1)).picked.map((c) => c.id)]).toEqual([what, ["C-1"]]);
    }
    // The same two cards at work (the fang, or a fix turn in review) still fill the limit.
    const working = [inPhase(on("A-1"), "in_progress", ["fang"]), inPhase(on("B-1"), "review", ["fix"])];
    expect(plan([next], working, rules()).waiting.get("C-1")).toBe(
      "2 cards already write src/heart.ts (A-1, B-1), the limit of scheduler.sharedFileConcurrency (2)",
    );
  });

  it("limits Markdown files under docs/ by scheduler.sharedDocsConcurrency, 4 by default", () => {
    expect(shipped.sharedDocsConcurrency).toBe(4);
    const three = ["A-1", "B-1", "C-1"].map((id) => running(writer(id, "docs/architecture.md")));
    expect(
      plan([writer("D-1", "docs/architecture.md")], three, shippedRules()).picked.map((c) => c.id),
    ).toEqual(["D-1"]);
    const four = [...three, running(writer("D-1", "docs/architecture.md"))];
    expect(plan([writer("E-1", "docs/architecture.md")], four, shippedRules()).waiting.get("E-1")).toBe(
      "4 cards already write docs/architecture.md (A-1, B-1, C-1, D-1), the limit of scheduler.sharedDocsConcurrency (4)",
    );
    // The conflict feedback lowering the shared-file limit to 1 leaves the docs limit alone.
    expect(
      plan([writer("D-1", "docs/architecture.md")], three, shippedRules(1)).picked.map((c) => c.id),
    ).toEqual(["D-1"]);
  });

  it("applies scheduler.sharedDocsConcurrency to a Markdown pattern under docs/, not to a docs folder", () => {
    const pattern = (id: string, glob: string) => card({ id, writeScope: [glob, `src/${id}/**`] });
    const two = (glob: string) => ["A-1", "B-1"].map((id) => running(pattern(id, glob)));
    // The shape of scope the shipped impliedScope.adrNumber rule writes.
    expect(
      plan([pattern("C-1", "docs/adr/*-notes.md")], two("docs/adr/*-notes.md"), shippedRules()).picked.map(
        (c) => c.id,
      ),
    ).toEqual(["C-1"]);
    expect(plan([pattern("C-1", "docs/**")], two("docs/**"), shippedRules()).waiting.get("C-1")).toBe(
      "2 cards already write docs/** (A-1, B-1), the limit of scheduler.sharedFileConcurrency (2)",
    );
  });

  it("keeps scheduler.sharedFileConcurrency for files outside docs/**/*.md", () => {
    for (const file of ["docs/schema.json", "src/heart.ts", "README.md"]) {
      const two = ["A-1", "B-1"].map((id) => running(writer(id, file)));
      expect([file, plan([writer("C-1", file)], two, shippedRules()).waiting.get("C-1")]).toEqual([
        file,
        `2 cards already write ${file} (A-1, B-1), the limit of scheduler.sharedFileConcurrency (2)`,
      ]);
    }
  });

  it("holds a file a card moves, splits or deletes alone whatever its phase or path", () => {
    // A mergeable path too: a merge cannot follow a file that moved.
    for (const file of ["docs/operations.md", "src/old.ts", "docs/glossary.md", "brain/CHANGELOG.md"]) {
      const mover = card({
        id: "M-1",
        status: "merging",
        title: `Split ${file} into topics`,
        writeScope: [file],
      });
      const next = writer("N-1", file);
      for (const h of [running(mover), waiting(mover)]) {
        const p = plan([next], [h], rules({ mergeablePaths: ["docs/glossary.md"] }));
        expect([file, h.writing, p.picked]).toEqual([file, h.writing, []]);
        expect(p.waiting.get("N-1")).toBe(
          `it must not share ${file} with M-1: M-1 moves, splits or deletes ${file}, so it holds that file alone until it merges`,
        );
      }
    }
  });
});
