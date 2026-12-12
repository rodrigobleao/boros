import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { MIGRATIONS } from "../db/migrations";
import { mergeHistory } from "./card-stops";
import { RecoveryStore } from "./recovery";

const HISTORY_VERSION = 36;

function world(start = "2026-12-08T10:00:00.000Z") {
  const db = new Db(":memory:");
  let now = new Date(start);
  const clock = {
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
  const recovery = new RecoveryStore(db, () => now);
  /** The cached card's status, as cacheCard leaves it before dropping a done or cancelled card's recovery. */
  const status = (card: string, s: string) =>
    db.run(
      `INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, ?, 'low', '{}', ?)
       ON CONFLICT(project, id) DO UPDATE SET status = excluded.status`,
      card,
      s,
      now.toISOString(),
    );
  const started = (version: string) =>
    db.run(
      "INSERT INTO events (at, project, card, kind, actor, data) VALUES (?, '', NULL, 'heart.started', 'heart', ?)",
      now.toISOString(),
      JSON.stringify({ version }),
    );
  const block = (card: string, cause: "crash" | "conflict" | "review_exhausted", reason: string) =>
    recovery.record("app", card, cause, reason, recovery.plan("app", card, cause));
  return { db, clock, recovery, status, started, block, now: () => now.toISOString() };
}

describe("the card stops history (HEART-163)", () => {
  it("appends one row per stop with its cause, full reason, attempt per cause, heart version and plan", () => {
    const w = world();
    w.started("v0.4.29");
    const long = `the run crashed: ${"x".repeat(1_000)}`;
    w.block("APP-1", "crash", long);
    const firstDue = w.recovery.get("app", "APP-1")?.dueAt;
    w.clock.advance(60_000);
    w.block("APP-1", "conflict", "conflicts in src/a.ts");
    w.clock.advance(60_000);
    w.block("APP-1", "crash", "crashed again");
    w.clock.advance(60_000);
    w.block("APP-1", "review_exhausted", "review kept asking");

    const stops = w.recovery.stops.list("app", "APP-1");
    expect(stops).toHaveLength(4);
    expect(stops[0]).toMatchObject({
      project: "app",
      card: "APP-1",
      cause: "crash",
      reason: long,
      attempt: 1,
      heartVersion: "v0.4.29",
      stoppedAt: "2026-12-08T10:00:00.000Z",
      plan: "retry",
      dueAt: firstDue,
      planNote: null,
      backfilled: false,
    });
    expect(stops.map((s) => [s.cause, s.attempt])).toEqual([
      ["crash", 1],
      ["conflict", 1],
      ["crash", 2],
      ["review_exhausted", 1],
    ]);
    expect(stops[3]).toMatchObject({
      plan: "digest",
      dueAt: null,
      planNote: "cause review_exhausted has no automatic retry",
    });
  });

  it("records each stop's outcome: blocked again, resumed, then done or cancelled", () => {
    const w = world();
    w.block("APP-1", "crash", "first");
    w.clock.advance(30_000);
    w.recovery.resumed("app", "APP-1");
    const resumedAt = w.now();
    w.clock.advance(30_000);
    w.block("APP-1", "crash", "second");
    const blockedAgainAt = w.now();
    w.clock.advance(30_000);
    w.status("APP-1", "done");
    w.recovery.drop("app", "APP-1");
    const doneAt = w.now();

    const [first, second] = w.recovery.stops.list("app", "APP-1");
    expect(first).toMatchObject({ resumedAt, ended: "blocked", endedAt: blockedAgainAt });
    expect(second).toMatchObject({ resumedAt: null, ended: "done", endedAt: doneAt });

    w.block("APP-2", "crash", "stopped");
    w.status("APP-2", "cancelled");
    w.recovery.drop("app", "APP-2");
    expect(w.recovery.stops.list("app", "APP-2")[0]).toMatchObject({ ended: "cancelled" });
  });

  it("reads a recovery dropped for a retry by hand as resumed, and leaves the stop open", () => {
    const w = world();
    w.block("APP-1", "review_exhausted", "review kept asking");
    w.status("APP-1", "blocked");
    w.clock.advance(5_000);
    w.recovery.drop("app", "APP-1");
    expect(w.recovery.stops.list("app", "APP-1")[0]).toMatchObject({ resumedAt: w.now(), ended: null });
  });

  it("keeps card_recovery's meaning: the last stop only, its attempts reset by a drop", () => {
    const w = world();
    w.block("APP-1", "crash", "first");
    w.block("APP-1", "conflict", "second");
    expect(w.db.all("SELECT card_id FROM card_recovery")).toHaveLength(1);
    expect(w.recovery.get("app", "APP-1")).toMatchObject({
      cause: "conflict",
      reason: "second",
      attempts: { crash: 1, conflict: 1 },
    });
    w.recovery.drop("app", "APP-1");
    expect(w.recovery.get("app", "APP-1")).toBeNull();
    // The history outlives the drop.
    expect(w.recovery.stops.list("app", "APP-1")).toHaveLength(2);
  });

  it("gives a merged card's runs and rebases, with the files they conflicted on", () => {
    const w = world();
    for (let i = 0; i < 3; i++)
      w.db.run(
        "INSERT INTO card_attempts (project, card_id, started_at) VALUES ('app', 'APP-1', ?)",
        w.now(),
      );
    w.recovery.rebased("app", "APP-1", []);
    w.recovery.rebased("app", "APP-1", ["src/a.ts", "src/b.ts"]);
    w.recovery.rebased("app", "APP-1", ["src/a.ts"]);
    w.recovery.rebased("app", "APP-2", ["src/other.ts"]);
    expect(mergeHistory(w.db, "app", "APP-1")).toEqual({
      conflictFiles: ["src/a.ts", "src/b.ts"],
      runs: 3,
      rebases: 3,
    });
    expect(mergeHistory(w.db, "app", "APP-3")).toEqual({ conflictFiles: [], runs: 0, rebases: 0 });
  });
});

describe("the card stops migration (HEART-163)", () => {
  it("backfills past card.blocked notifications as stops marked backfilled", () => {
    const file = join(tempDir("card-stops"), "state.db");
    const before = new Db(file, { migrations: MIGRATIONS.filter((m) => m.version < HISTORY_VERSION) });
    const notify = (id: string, event: string, title: string, body: string, url: string | null, at: string) =>
      before.run(
        "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, at) VALUES (?, ?, 'normal', 'day', ?, ?, ?, 0, ?)",
        id,
        event,
        title,
        body,
        url,
        at,
      );
    notify("n1", "card.blocked", "APP-1 blocked", "the run crashed", "/p/app", "2026-12-01T10:00:00.000Z");
    notify("n2", "card.blocked", "API-7 blocked", "conflicts", "/p/api", "2026-12-02T10:00:00.000Z");
    notify("n3", "card.done", "APP-2 done", "merged", "/p/app", "2026-12-03T10:00:00.000Z");
    notify("n4", "card.blocked", "odd", "no card", null, "2026-12-04T10:00:00.000Z");
    before.close();

    const db = new Db(file);
    const recovery = new RecoveryStore(db);
    expect(recovery.stops.list("app", "APP-1")).toEqual([
      expect.objectContaining({
        cause: "unrecorded",
        reason: "the run crashed",
        stoppedAt: "2026-12-01T10:00:00.000Z",
        plan: "unknown",
        backfilled: true,
        ended: null,
      }),
    ]);
    expect(recovery.stops.list("api", "API-7")).toHaveLength(1);
    expect(db.all("SELECT id FROM card_stops")).toHaveLength(2);
    db.close();
  });

  it("leaves backfilled stops out of the attempts and outcomes of new ones", () => {
    const w = world();
    w.db.run(
      "INSERT INTO card_stops (project, card_id, cause, reason, attempt, stopped_at, plan, backfilled) VALUES ('app', 'APP-1', 'crash', 'old', 0, '2026-12-01T10:00:00.000Z', 'unknown', 1)",
    );
    w.block("APP-1", "crash", "new");
    const [old, fresh] = w.recovery.stops.list("app", "APP-1");
    expect(old).toMatchObject({ backfilled: true, ended: null });
    expect(fresh).toMatchObject({ attempt: 1, backfilled: false });
  });
});
