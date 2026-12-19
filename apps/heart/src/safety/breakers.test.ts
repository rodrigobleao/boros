import { join } from "node:path";
import type { Card, EventName, Project, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { type CiInspection, type CiJob, type CiVerdict, classify } from "../ci/classify";
import { SettingsStore } from "../settings/store";
import type { TrialFate } from "./breakers";
import { Safety } from "./safety";

const brain = join(import.meta.dirname, "../../../../brain");

/** The thresholds brain/defaults.yaml ships. */
function shipped(): Settings["safety"] {
  const dir = tempDir("breakers");
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  }).get().safety;
}

function safety(opts: { knownFlaky?: (project: string, repo: string, test: string) => boolean } = {}) {
  let now = Date.parse("2026-12-10T10:00:00Z");
  const kv = new Map<string, string>();
  const notes: Array<{ project: string; title: string; detail: string }> = [];
  const notifications: Array<{ event: EventName; title: string; body: string }> = [];
  const settings = shipped();
  const s = new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date(now),
    settings: () => settings,
    projects: () => ["app"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: (project, note) => notes.push({ project, ...note }),
    notify: (event, title, body) => notifications.push({ event, title, body }),
    changed: () => {},
    ...(opts.knownFlaky ? { knownFlaky: opts.knownFlaky } : {}),
  });
  const later = (ms: number) => {
    now += ms;
  };
  return { s, notes, notifications, later, settings };
}

const MIN = 60_000;

/** A code failure the classifier names after `tests` (or after a job and step when `tests` is empty). */
const code = (...tests: string[]): CiVerdict =>
  tests.length > 0
    ? { kind: "code", failing: tests, signature: `code:${tests.join("|")}`, startedAt: null, named: "tests" }
    : {
        kind: "code",
        failing: ["check › Run pnpm test"],
        signature: "code:check › Run pnpm test",
        startedAt: null,
        named: "jobs",
      };

const card = (id: string) => ({ id, repo: "app" });

/** Code failures on distinct cards, each naming its own test. */
function failOn(s: Safety, ...ids: string[]): void {
  for (const id of ids) s.verdict("app", card(id), code(`src/${id}.test.ts > ${id} > works`));
}

// ---------- 2026-12-12's three red runs, as GitHub recorded their jobs ----------

const job = (
  run: number,
  attempt: number,
  name: string,
  conclusion: string,
  extra: Partial<CiJob> = {},
): CiJob => ({
  name,
  run,
  attempt,
  status: "completed",
  conclusion,
  steps: 10,
  failedSteps: [],
  messages: [],
  failures: [],
  ...extra,
});

/** The jobs every run of boros's CI has, passing, and the aggregate `CI passed` job. */
const passing = (run: number, attempt: number, except: string[]): CiJob[] =>
  [
    "unit (shared, ui, supervisor, watchdog)",
    "unit (heart)",
    "heart.test.ts (1/2)",
    "heart.test.ts (2/2)",
    "crash",
    "e2e",
    "lint + typecheck",
  ]
    .filter((n) => !except.includes(n))
    .map((n) => job(run, attempt, n, "success"));

const aggregate = (run: number, attempt: number): CiJob =>
  job(run, attempt, "CI passed", "failure", {
    steps: 3,
    failedSteps: ["Every check succeeded"],
    messages: ["Process completed with exit code 1."],
  });

/** SWEEP-1, run 48993722163: two jobs cancelled on both attempts, the aggregate red only because of them. */
const SWEEP_1: CiInspection = {
  sha: "a".repeat(40),
  startedAt: "2026-12-12T15:49:15Z",
  jobs: [1, 2].flatMap((attempt) => [
    ...passing(48993722163, attempt, ["heart.test.ts (1/2)", "unit (heart)"]),
    job(48993722163, attempt, "heart.test.ts (1/2)", "cancelled", {
      failedSteps: [],
    }),
    job(48993722163, attempt, "unit (heart)", "cancelled"),
    aggregate(48993722163, attempt),
  ]),
};

const SAFETY_TEST =
  "src/safety/heart-safety.test.ts > a project's circuit breaker > opens on red CI runs: running cards merge, no new card starts, then one half-open card closes it";
const SPEND_TEST =
  "src/heart/spend-alarm.test.ts > spend-rate alarm (HEART-168) > the 22:30 burst raises exactly one time-sensitive alarm";

/** HEART-158, run 48995411902: two jobs failed on tests that are known flaky. */
const HEART_158: CiInspection = {
  sha: "b".repeat(40),
  startedAt: "2026-12-12T16:05:57Z",
  jobs: [
    ...passing(48995411902, 1, ["unit (heart)", "heart.test.ts (2/2)"]),
    job(48995411902, 1, "unit (heart)", "failure", {
      failedSteps: ["Run pnpm test:heart-unit"],
      failures: [SAFETY_TEST],
    }),
    job(48995411902, 1, "heart.test.ts (2/2)", "failure", {
      failedSteps: ["Run pnpm test:heart --shard=2/2"],
      failures: [SPEND_TEST],
    }),
    aggregate(48995411902, 1),
  ],
};

/** FIX-229, run 48992594464: heart.test.ts (1/2) failed on both attempts, naming no test. */
const FIX_229: CiInspection = {
  sha: "c".repeat(40),
  startedAt: "2026-12-12T15:38:05Z",
  jobs: [1, 2].flatMap((attempt) => [
    ...passing(48992594464, attempt, ["heart.test.ts (1/2)"]),
    job(48992594464, attempt, "heart.test.ts (1/2)", "failure", {
      failedSteps: ["Run pnpm test:heart --shard=1/2"],
      messages: ["Process completed with exit code 1."],
    }),
    aggregate(48992594464, attempt),
  ]),
};

const project = { slug: "app" } as Pick<Project, "slug"> as Project;
const cardOf = (id: string) => ({ id, repo: "app" }) as Pick<Card, "id" | "repo"> as Card;

describe("what a project's circuit breaker counts (FIX-248)", () => {
  it("counts only FIX-229 of 2026-12-12's three red runs, and stays closed", async () => {
    const flaky = new Set([SAFETY_TEST, SPEND_TEST]);
    const { s } = safety({ knownFlaky: (_p, _r, test) => flaky.has(test) });
    const runs = new Map([
      ["SWEEP-1", SWEEP_1],
      ["HEART-158", HEART_158],
      ["FIX-229", FIX_229],
    ]);
    // The runner's CI gate, classifying with the real classifier.
    const gate = s.countingVerdicts({
      inspectCard: async (_p: Project, c: Card, _branch: string) => classify(runs.get(c.id) ?? null),
    });
    const verdicts: string[] = [];
    for (const id of runs.keys()) verdicts.push((await gate.inspectCard(project, cardOf(id), "b")).kind);
    expect(verdicts).toEqual(["infrastructure", "code", "code"]);
    expect(s.breakers.counted("app")).toEqual(["FIX-229"]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("never counts cancelled, infrastructure or flaky runs", () => {
    const { s } = safety();
    for (const id of ["APP-1", "APP-2", "APP-3"]) {
      s.verdict("app", card(id), classify(SWEEP_1));
      s.verdict("app", card(id), {
        kind: "infrastructure",
        cause: "billing",
        detail: "spending limit",
        action: "pay",
        signature: "infra:billing",
        startedAt: null,
      });
      s.verdict("app", card(id), {
        kind: "flaky",
        green: false,
        jobs: ["e2e"],
        signature: "flaky:e2e",
        startedAt: null,
      });
    }
    expect(s.breakers.counted("app")).toEqual([]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("never counts a code failure made only of known-flaky or quarantined tests", () => {
    const { s } = safety({ knownFlaky: (_p, repo, test) => repo === "app" && test.startsWith("flaky") });
    for (const id of ["APP-1", "APP-2", "APP-3"]) s.verdict("app", card(id), code("flaky > a", "flaky > b"));
    expect(s.breakers.counted("app")).toEqual([]);
    s.verdict("app", card("APP-4"), code("flaky > a", "real > c"));
    expect(s.breakers.counted("app")).toEqual(["APP-4"]);
  });

  it("counts a card's repeated code failures once", () => {
    const { s, later } = safety();
    for (let i = 0; i < 5; i++) {
      s.verdict("app", card("APP-1"), code());
      later(5 * MIN);
    }
    s.verdict("app", card("APP-2"), code());
    expect(s.breakers.counted("app")).toEqual(["APP-1", "APP-2"]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("opens on code failures on 3 distinct cards within the window, holds new cards and notifies breaker.opened", () => {
    const { s, notifications, settings } = safety();
    expect(settings.breakers.codeFailureCards).toBe(3);
    failOn(s, "APP-1", "APP-2");
    expect(s.startHold("app")).toBeNull();
    failOn(s, "APP-3");
    expect(s.breakers.view("app").state).toBe("open");
    expect(s.startHold("app")).toMatch(
      /circuit breaker.*code failures on 3 cards within 60 minutes \(APP-1, APP-2, APP-3\)/,
    );
    expect(notifications).toEqual([
      expect.objectContaining({
        event: "breaker.opened",
        body: expect.stringContaining("code failures on 3 cards"),
      }),
    ]);
  });

  it("forgets a code failure older than the window", () => {
    const { s, later } = safety();
    failOn(s, "APP-1", "APP-2");
    later(60 * MIN);
    failOn(s, "APP-3");
    expect(s.breakers.counted("app")).toEqual(["APP-3"]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("forgets a card's failures once its CI is green or it merges", () => {
    const { s } = safety();
    failOn(s, "APP-1", "APP-2");
    s.ci("app", "APP-1", "success");
    s.merged("app", "APP-2");
    failOn(s, "APP-3");
    expect(s.breakers.counted("app")).toEqual(["APP-3"]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("opens on the same failing test on 2 cards", () => {
    const { s } = safety();
    s.verdict("app", card("APP-1"), code("src/a.test.ts > a > works"));
    expect(s.breakers.view("app").state).toBe("closed");
    s.verdict("app", card("APP-2"), code("src/b.test.ts > b > works", "src/a.test.ts > a > works"));
    expect(s.breakers.view("app")).toMatchObject({
      state: "open",
      cause: "the same failing test on 2 cards (APP-1, APP-2): src/a.test.ts > a > works",
    });
  });

  it("does not call two cards failing in the same job and step the same failure", () => {
    const { s } = safety();
    s.verdict("app", card("APP-1"), code());
    s.verdict("app", card("APP-2"), code());
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("opens when main is red, half-open at once: the critical fix is its one try and its merge closes it", () => {
    const { s, notifications } = safety();
    s.mainRed("app", "Main is red: app/app");
    expect(s.breakers.view("app")).toMatchObject({ state: "half_open", cause: "Main is red: app/app" });
    expect(notifications.map((n) => n.event)).toEqual(["breaker.opened"]);
    expect(s.startHold("app")).toBeNull();
    s.started("app", "FIX-1");
    expect(s.startHold("app")).toMatch(/FIX-1 is its one try/);
    s.merged("app", "FIX-1");
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("opens again for the full cool-down when a red main's critical fix fails", () => {
    const { s } = safety();
    s.mainRed("app", "Main is red: app/app");
    s.started("app", "FIX-1");
    s.blocked("app", "FIX-1", "ci_failed");
    const v = s.breakers.view("app");
    expect(v.state).toBe("open");
    expect((Date.parse(v.halfOpenAt ?? "") - Date.parse(v.openedAt ?? "")) / MIN).toBe(60);
  });

  it("never opens on blocked cards that are not its half-open try", () => {
    const { s } = safety();
    for (const [i, cause] of (
      ["ci_failed", "review_exhausted", "crash", "review_exhausted"] as const
    ).entries())
      s.blocked("app", `APP-${i}`, cause);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("keeps an open breaker stored before FIX-248 open", () => {
    const kv = new Map<string, string>();
    const at = "2026-12-10T09:50:00Z";
    kv.set(
      "safety.breaker.app",
      JSON.stringify({
        cause: "3 consecutive red CI runs",
        openedAt: at,
        halfOpenAt: "2026-12-10T10:20:00Z",
        coolDownMs: 30 * MIN,
        trial: null,
        redCi: 3,
        reviewExhausted: 0,
        blocked: 0,
      }),
    );
    const settings = shipped();
    const s = new Safety({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      now: () => new Date("2026-12-10T10:00:00Z"),
      settings: () => settings,
      projects: () => ["app"],
      running: () => [],
      abort: () => {},
      eating: () => false,
      resumeEat: () => {},
      record: () => {},
      notify: () => {},
      changed: () => {},
    });
    expect(s.breakers.view("app")).toMatchObject({ state: "open", openedAt: at });
  });
});

describe("a project's circuit breaker", () => {
  it("lets exactly one card start after its cool-down, and that card's merge closes it", () => {
    const { s, later } = safety();
    failOn(s, "APP-1", "APP-2", "APP-3");
    later(30 * MIN - 1);
    expect(s.startHold("app")).not.toBeNull();
    later(1);
    expect(s.breakers.view("app").state).toBe("half_open");
    expect(s.startHold("app")).toBeNull();
    s.started("app", "APP-9");
    expect(s.startHold("app")).toMatch(/APP-9 is its one try/);
    s.merged("app", "APP-9");
    expect(s.breakers.view("app").state).toBe("closed");
    expect(s.startHold("app")).toBeNull();
  });

  it("opens again with double the cool-down when the half-open card fails, up to 4 hours", () => {
    const { s, later } = safety();
    failOn(s, "APP-1", "APP-2", "APP-3");
    const cooldowns: number[] = [];
    for (let i = 0; i < 5; i++) {
      const v = s.breakers.view("app");
      const wait = Date.parse(v.halfOpenAt ?? "") - Date.parse(v.openedAt ?? "");
      cooldowns.push(wait / MIN);
      later(wait);
      s.started("app", `TRY-${i}`);
      // Any failure of the try counts, even a cause that never opens a closed breaker.
      s.blocked("app", `TRY-${i}`, "conflict");
    }
    expect(cooldowns).toEqual([30, 60, 120, 240, 240]);
    expect(s.breakers.view("app").state).toBe("open");
  });

  it("is closed by hand", () => {
    const { s, notes } = safety();
    failOn(s, "APP-1", "APP-2", "APP-3");
    expect(s.closeBreaker("app")).toMatch(/is closed/);
    expect(s.breakers.view("app")).toEqual({
      state: "closed",
      cause: null,
      openedAt: null,
      halfOpenAt: null,
      trial: null,
    });
    expect(notes.map((n) => n.title)).toEqual(["Circuit breaker opened", "Circuit breaker closed"]);
  });
});

describe("the kill switch", () => {
  it("records every engage and release in the covered projects' digests", () => {
    const { s, notes } = safety();
    s.engage("app", "a bad deploy");
    s.release("app");
    s.engage(null, "everything stops");
    s.release(null);
    expect(notes.map((n) => n.title)).toEqual([
      "Kill switch engaged for app",
      "Kill switch released for app",
      "Kill switch engaged globally",
      "Kill switch released globally",
    ]);
  });
});

describe("an open breaker's hold, scoped to its failing area (FIX-249)", () => {
  type Held = Parameters<Safety["cardHold"]>[1];
  const ready = (id: string, writeScope: string[], extra: Partial<Held> = {}): Held => ({
    id,
    repo: "app",
    writeScope,
    risk: "low",
    tokenBudget: 300_000,
    createdAt: "2026-12-10T09:00:00Z",
    ...extra,
  });
  /** Open the breaker on two cards failing the same test in src/shared, then diagnose it. */
  function opened(diagnose = true) {
    const t = safety();
    for (const id of ["A-1", "A-2"])
      t.s.verdict("app", { id, repo: "app", writeScope: [`src/${id}/**`] }, code("src/shared/x.test.ts > x"));
    expect(t.s.breakers.view("app").state).toBe("open");
    const openedAt = t.s.breakers.view("app").openedAt ?? "";
    if (diagnose)
      t.s.breakers.diagnosed(
        "app",
        openedAt,
        { kind: "same_test", summary: "Diagnosis: x", action: "Action: y" },
        null,
      );
    return t;
  }

  it("starts a Ready card whose write scope cannot touch the failing area and holds one that can, with the reason", () => {
    const { s } = opened();
    const away = ready("B-1", ["docs/**"]);
    const near = ready("B-2", ["src/shared/**"]);
    expect(s.cardHold("app", away, [away, near])).toBeNull();
    expect(s.cardHold("app", near, [away, near])).toMatch(
      /^circuit breaker: its circuit breaker is open .*B-2's write scope can touch the failing area: app:src\/A-1\/\*\*, app:src\/A-2\/\*\*, app:src\/shared\/x\.test\.ts/,
    );
  });

  it("holds every card until the breaker is diagnosed", () => {
    const { s } = opened(false);
    const away = ready("B-1", ["docs/**"]);
    expect(s.cardHold("app", away, [away])).toMatch(/^circuit breaker: its circuit breaker is open/);
  });

  it("holds every card when the scoped hold is off", () => {
    const t = opened();
    t.settings.breakers.scopedHold = false;
    const away = ready("B-1", ["docs/**"]);
    expect(t.s.cardHold("app", away, [away])).toMatch(/^circuit breaker: its circuit breaker is open/);
  });

  it("makes the smallest low-risk Ready card that touches the failing area the half-open try", () => {
    const t = opened();
    t.later(30 * MIN);
    expect(t.s.breakers.view("app").state).toBe("half_open");
    const away = ready("B-1", ["docs/**"], { tokenBudget: 10_000 });
    const risky = ready("B-2", ["src/shared/**"], { risk: "medium", tokenBudget: 10_000 });
    const big = ready("B-3", ["src/**"], { tokenBudget: 500_000 });
    const small = ready("B-4", ["src/shared/x.test.ts"], { tokenBudget: 100_000 });
    const all = [away, risky, big, small];
    expect(t.s.breakers.trialCard("app", all)?.id).toBe("B-4");
    expect(t.s.cardHold("app", big, all)).toMatch(/B-4, the smallest low-risk Ready card .* is its one try/);
    expect(t.s.cardHold("app", risky, all)).toMatch(/B-4, the smallest .* is its one try/);
    // A card that cannot touch the area starts, and is not the try.
    expect(t.s.cardHold("app", away, all)).toBeNull();
    t.s.started("app", away.id, away, all);
    expect(t.s.breakers.view("app").trial).toBeNull();
    expect(t.s.cardHold("app", small, all)).toBeNull();
    t.s.started("app", small.id, small, all);
    expect(t.s.breakers.view("app").trial).toBe("B-4");
    t.s.merged("app", "B-4");
    expect(t.s.breakers.view("app").state).toBe("closed");
  });
});

describe("a half-open try that cannot pass, and the fix card it waits on (FIX-265)", () => {
  type Held = Parameters<Safety["cardHold"]>[1];
  const TEST = "src/heart/quota-reset-boundary.test.ts > a quota refusal > retries";
  const held = (id: string, writeScope: string[], extra: Partial<Held> = {}): Held => ({
    id,
    repo: "app",
    writeScope,
    risk: "low",
    tokenBudget: 300_000,
    createdAt: "2026-12-12T09:00:00Z",
    ...extra,
  });
  /** 2026-12-12: the same test failed on two cards and the breaker opened, then went half-open with FIX-211 as its try. */
  function halfOpenWithTrial() {
    const t = safety();
    for (const id of ["A-1", "A-2"])
      t.s.verdict("app", { id, repo: "app", writeScope: [`src/${id}/**`] }, code(TEST));
    const openedAt = t.s.breakers.view("app").openedAt ?? "";
    t.s.breakers.diagnosed(
      "app",
      openedAt,
      { kind: "same_test", summary: "Diagnosis: x", action: "Action: FIX-263 fixes the test" },
      null,
    );
    t.later(30 * MIN);
    const trial = held("FIX-211", ["src/heart/**"]);
    t.s.started("app", trial.id, trial, [trial]);
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
    return t;
  }
  const fixCard = (title = `Breaker: a test fails on several cards: ${TEST}`) =>
    held("FIX-263", ["src/heart/quota-reset-boundary.test.ts"], { title, type: "fix", tokenBudget: 150_000 });

  it("counts a try that stays red on the failing test as failed after the cool-down, freeing the try", () => {
    const t = halfOpenWithTrial();
    t.s.verdict("app", { id: "FIX-211", repo: "app" }, code(TEST, "src/other.test.ts > o"));
    t.later(30 * MIN - 1);
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
    t.later(1);
    const v = t.s.breakers.view("app");
    expect(v).toMatchObject({ state: "open", trial: null });
    expect(v.cause).toMatch(/^FIX-211, its half-open try, failed src\/heart\/quota-reset-boundary/);
    // A failed try doubles the cool-down; after it another card is the try.
    expect((Date.parse(v.halfOpenAt ?? "") - Date.parse(v.openedAt ?? "")) / MIN).toBe(60);
    t.later(60 * MIN);
    const next = held("APP-9", ["src/heart/**"]);
    t.s.started("app", next.id, next, [next]);
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-9" });
  });

  it("keeps waiting on a try that is red on another test, or green again", () => {
    const t = halfOpenWithTrial();
    t.s.verdict("app", { id: "FIX-211", repo: "app" }, code("src/other.test.ts > o"));
    t.later(60 * MIN);
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
    t.s.verdict("app", { id: "FIX-211", repo: "app" }, code(TEST));
    t.later(10 * MIN);
    t.s.ci("app", "FIX-211", "success");
    t.later(60 * MIN);
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
  });

  it("starts the FIX card filed for the failing test while open and while half-open with another try", () => {
    const open = safety();
    for (const id of ["A-1", "A-2"]) open.s.verdict("app", { id, repo: "app" }, code(TEST));
    expect(open.s.breakers.view("app").state).toBe("open");
    const fix = fixCard();
    expect(open.s.cardHold("app", fix, [fix])).toBeNull();

    const t = halfOpenWithTrial();
    expect(t.s.cardHold("app", fix, [fix])).toBeNull();
    // Starting does not take the try from FIX-211.
    t.s.started("app", fix.id, fix, [fix]);
    expect(t.s.breakers.view("app").trial).toBe("FIX-211");
    // Any other card touching the area still waits.
    const other = held("APP-5", ["src/heart/**"]);
    expect(t.s.cardHold("app", other, [other])).not.toBeNull();
    const unrelated = fixCard("Breaker: a test fails on several cards: src/x.test.ts > x");
    expect(t.s.cardHold("app", unrelated, [unrelated])).not.toBeNull();
  });

  it("names the half-open try, and its red failing test, when cardHold holds a card", () => {
    const t = halfOpenWithTrial();
    const other = held("APP-5", ["src/heart/**"]);
    expect(t.s.cardHold("app", other, [other])).toMatch(
      /^circuit breaker: its circuit breaker is half-open: FIX-211 is its one try/,
    );
    t.s.verdict("app", { id: "FIX-211", repo: "app" }, code(TEST));
    expect(t.s.cardHold("app", other, [other])).toMatch(
      /FIX-211 is its one try, red on src\/heart\/quota-reset-boundary\.test\.ts .* since .* \(it counts as failed at 2026-12-10T11:00:00\.000Z\)/,
    );
  });
});

describe("a half-open try that ends without a merge (boros#1428)", () => {
  /** A red main's breaker, half-open at once, with APP-1 as its one try; `fates` says what became of each card. */
  function halfOpen() {
    const kv = new Map<string, string>();
    const notes: Array<{ title: string; detail: string }> = [];
    const fates = new Map<string, TrialFate>();
    const s = new Safety({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      now: () => new Date("2026-12-18T21:00:00Z"),
      settings: () => shipped(),
      projects: () => ["app"],
      running: () => [],
      abort: () => {},
      eating: () => false,
      resumeEat: () => {},
      record: (_project, note) => notes.push({ title: note.title, detail: note.detail }),
      notify: () => {},
      changed: () => {},
      trialFate: (_project, card) => fates.get(card) ?? "live",
    });
    s.mainRed("app", "main is red");
    s.started("app", "APP-1");
    expect(s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-1" });
    return { s, notes, fates };
  }

  it("closes the breaker when its try is done without a merge, and the digest names why", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "done");
    expect(t.s.breakers.view("app").state).toBe("closed");
    expect(t.notes.at(-1)).toEqual({
      title: "Circuit breaker closed",
      detail: "APP-1, its half-open try, ended done with no merge of it recorded. Cards start again.",
    });
  });

  it("frees the try when its card ends any other way, as when it leaves its run", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: null });
  });

  it("closes the breaker when a try its cancel freed is done afterwards", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.s.ended("app", "APP-1", "done");
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("reconciles a freed try that is done now at the tick by closing the breaker", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.fates.set("APP-1", "done");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("closes the breaker when a freed try is done after another card took the try", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.s.started("app", "APP-2");
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-2" });
    t.fates.set("APP-1", "done");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
    expect(t.notes.at(-1)?.detail).toBe(
      "APP-1, its half-open try, ended done with no merge of it recorded. Cards start again.",
    );
  });

  it("forgets a freed try that is back in Ready: its later done leaves the breaker half-open", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.s.left("app", "APP-1");
    t.fates.set("APP-1", "done");
    t.s.enforce();
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: null });
  });

  it("does nothing when the card that ended is not the try", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-2", "done");
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-1" });
  });

  it("reconciles a try whose card is done at the tick, with no event told", () => {
    const t = halfOpen();
    t.fates.set("APP-1", "done");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("reconciles a try whose card ended at the tick by freeing it", () => {
    const t = halfOpen();
    t.fates.set("APP-1", "ended");
    t.s.enforce();
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: null });
  });

  it("reconciles a blocked try at the tick by opening the breaker again", () => {
    const t = halfOpen();
    t.fates.set("APP-1", "blocked");
    t.s.enforce();
    expect(t.s.breakers.view("app")).toMatchObject({ state: "open", trial: null });
  });

  it("leaves a live or unknown try alone at the tick", () => {
    const t = halfOpen();
    t.s.enforce();
    t.fates.set("APP-1", "unknown");
    t.s.enforce();
    expect(t.s.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-1" });
  });

  it("closes the breaker when a freed try is done after a later try was freed too", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.s.started("app", "APP-2");
    t.s.ended("app", "APP-2", "ended");
    t.s.ended("app", "APP-1", "done");
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("reconciles at the tick a freed try that is done after a later try was freed too", () => {
    const t = halfOpen();
    t.s.ended("app", "APP-1", "ended");
    t.s.started("app", "APP-2");
    t.s.ended("app", "APP-2", "ended");
    t.fates.set("APP-1", "done");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("names a recorded merge as the reason when the try's merge is in the log", () => {
    const t = halfOpen();
    t.fates.set("APP-1", "merged");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
    expect(t.notes.at(-1)?.detail).toBe("APP-1, its half-open try, merged. Cards start again.");
  });
});

describe("the tick's breaker reconcile beside the kill switch (boros#1428)", () => {
  /** Two projects, `bad` whose cached try cannot be read and `app` with a running card; `problems` tells failures. */
  function twoProjects(withProblem: boolean) {
    const kv = new Map<string, string>();
    const aborted: string[] = [];
    const problems: string[] = [];
    const s = new Safety({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      now: () => new Date("2026-12-18T21:00:00Z"),
      settings: () => shipped(),
      projects: () => ["bad", "app"],
      running: () => [{ project: "app", card: "APP-9" }],
      abort: (project, card) => aborted.push(`${project}/${card}`),
      eating: () => false,
      resumeEat: () => {},
      record: () => {},
      notify: () => {},
      changed: () => {},
      trialFate: (project) => {
        if (project === "bad") throw new SyntaxError("Unexpected token in JSON");
        return "done";
      },
      ...(withProblem ? { problem: (_e: unknown, where: string) => void problems.push(where) } : {}),
    });
    for (const p of ["bad", "app"]) {
      s.mainRed(p, "main is red");
      s.started(p, `${p.toUpperCase()}-1`);
    }
    return { s, aborted, problems };
  }

  it("aborts what the kill switch covers and reconciles other projects when one project's reconcile fails", () => {
    const t = twoProjects(true);
    t.s.engage("app", "stop");
    expect(t.aborted).toEqual(["app/APP-9"]);
    expect(t.problems).toContain("reconciling the circuit breaker of bad");
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("throws a failed reconcile with its project only after the kill switch aborted what it covers", () => {
    const t = twoProjects(false);
    expect(() => t.s.engage("app", "stop")).toThrow(/reconciling the circuit breaker of bad/);
    expect(t.aborted).toEqual(["app/APP-9"]);
  });
});

describe("CI infrastructure and a green main (boros#1451)", () => {
  /** A red main's breaker whose main reads red while `main.red` is true; `fates` says what became of each card. */
  function redMain() {
    const kv = new Map<string, string>();
    const notes: Array<{ title: string; detail: string }> = [];
    const fates = new Map<string, TrialFate>();
    const main = { red: true };
    const s = new Safety({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      now: () => new Date("2026-12-18T20:00:00Z"),
      settings: () => shipped(),
      projects: () => ["app"],
      running: () => [],
      abort: () => {},
      eating: () => false,
      resumeEat: () => {},
      record: (_project, note) => notes.push({ title: note.title, detail: note.detail }),
      notify: () => {},
      changed: () => {},
      trialFate: (_project, card) => fates.get(card) ?? "live",
      mainRed: () => main.red,
    });
    s.mainRed("app", "Main is red: app/app");
    return { s, notes, fates, main };
  }

  const infra: CiVerdict = {
    kind: "infrastructure",
    cause: "runner_lost",
    detail: "the runner lost contact",
    action: "rerun",
    signature: "infra:runner_lost",
    startedAt: null,
  };

  it("never counts an infrastructure failure on a card's pull request toward the breaker", () => {
    const { s } = safety();
    for (const id of ["APP-1", "APP-2", "APP-3", "APP-4"]) s.verdict("app", card(id), infra);
    expect(s.breakers.counted("app")).toEqual([]);
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("frees a half-open try blocked for CI infrastructure instead of opening the breaker again", () => {
    const { s } = safety();
    failOn(s, "APP-1", "APP-2", "APP-3");
    const opened = s.breakers.view("app");
    // Half-open: the first card to start is the try; its infrastructure block says nothing of the change.
    s.breakers.diagnosed("app", opened.openedAt ?? "", null, null, { trial: "APP-9" });
    s.blocked("app", "APP-9", "ci_infrastructure");
    expect(s.breakers.view("app")).toMatchObject({
      state: "half_open",
      trial: null,
      openedAt: opened.openedAt,
    });
  });

  it("reads a main failing only on CI infrastructure as not red: a red main's breaker closes, none opens", () => {
    // An infrastructure failure on main opens no incident (boros#1449): the main-red state the breaker reads is false.
    const t = redMain();
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("half_open");
    t.main.red = false;
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("closes a red main's breaker at once when main reads green again, and the digest says why", () => {
    const t = redMain();
    t.s.started("app", "FIX-1");
    t.main.red = false;
    t.s.enforce();
    expect(t.s.breakers.view("app").state).toBe("closed");
    expect(t.notes.at(-1)).toEqual({
      title: "Circuit breaker closed",
      detail: "main of app is green again, so the red main that opened it is gone. Cards start again.",
    });
  });

  it("counts a half-open try ending no_changes on a green main as a success and closes the breaker", () => {
    // FIX-299 (boros#1419): a re-run turned main green, the fix ended no_changes, and the breaker reopened until 21:16Z.
    const t = redMain();
    t.s.started("app", "FIX-299");
    t.main.red = false;
    t.s.blocked("app", "FIX-299", "no_changes");
    expect(t.s.breakers.view("app").state).toBe("closed");
    expect(t.notes.at(-1)?.detail).toMatch(
      /FIX-299, its half-open try, ended no_changes while main of app is green again: it counts as a success/,
    );
  });

  it("closes rather than reopens when the reconcile finds a red main's try blocked on a green main", () => {
    const t = redMain();
    t.s.started("app", "FIX-299");
    t.main.red = false;
    t.s.ended("app", "FIX-299", "blocked");
    expect(t.s.breakers.view("app").state).toBe("closed");
  });

  it("still opens again with a doubled cool-down when a red main's try is blocked while main is red", () => {
    const t = redMain();
    t.s.started("app", "FIX-1");
    t.s.blocked("app", "FIX-1", "no_changes");
    const v = t.s.breakers.view("app");
    expect(v.state).toBe("open");
    expect(v.cause).toBe("FIX-1, its half-open try, was blocked (no_changes)");
  });
});
