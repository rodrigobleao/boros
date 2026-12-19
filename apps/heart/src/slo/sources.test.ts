import { join } from "node:path";
import type { CardStatus, NewEvent } from "@boros/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { LadderStore } from "../autopilot/ladder";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { CardStops } from "../pipeline/card-stops";
import type { SloThresholds } from "./slo";
import { computeSlos } from "./slo";
import { notEating, parseTagDates, quotaOut, sloInputs } from "./sources";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-13T12:00:00.000Z");

const T: SloThresholds = {
  windowDays: 7,
  shortWindowHours: 24,
  shortWindowMinOutcomes: 10,
  burnFeatureSlots: 1,
  decisions: { target: 1 },
  release: { target: 0.99, maxLagMinutes: 60 },
  board: { target: 0.99, maxStaleSeconds: 60 },
  ready: { target: 0.9, maxWaitMinutes: 2 },
  blocked: { target: 0.9, remedyMinutes: 15 },
};

let db: Db;
let clock = NOW;
let log: EventLog;

beforeEach(() => {
  db = new Db(":memory:");
  clock = NOW;
  log = new EventLog(db, { now: () => new Date(clock) });
});

/** Appends `event` as if it happened at `at`. */
function at(when: number, event: NewEvent): void {
  clock = when;
  log.append(event);
  clock = NOW;
}

function status(when: number, card: string, from: CardStatus | null, to: CardStatus): void {
  at(when, { kind: "card.status_changed", project: "p", card, actor: "heart", data: { from, to } });
}

function eating(when: number, state: "eating" | "idle"): void {
  at(when, { kind: "eat.changed", project: "p", card: null, actor: "user", data: { state, reason: null } });
}

function inputs(over: { projects?: string[] } = {}) {
  return sloInputs(
    { db, now: () => new Date(NOW), projects: () => over.projects ?? [], releases: () => [] },
    T,
  );
}

describe("SLO sources", () => {
  it("reads a decision dropped back to Ready without an answer as lost", () => {
    status(NOW - 3 * HOUR, "p#1", "in_progress", "needs_decision");
    status(NOW - 2 * HOUR, "p#1", "needs_decision", "ready");
    status(NOW - 3 * HOUR, "p#2", "in_progress", "needs_decision");
    status(NOW - 2 * HOUR, "p#2", "needs_decision", "in_progress");
    const waits = inputs().decisions;
    expect(waits.map((w) => [w.card, w.answered])).toEqual([
      ["p#1", false],
      ["p#2", true],
    ]);
  });

  it("reads a decision recorded in the ledger as answered even when the card went back to Ready", () => {
    status(NOW - 3 * HOUR, "p#1", "in_progress", "needs_decision");
    db.run(
      "INSERT INTO decisions (id, project, card_id, kind, json, created_at) VALUES ('D-1', 'p', 'p#1', 'reported', '{}', ?)",
      new Date(NOW - 150 * MIN).toISOString(),
    );
    status(NOW - 2 * HOUR, "p#1", "needs_decision", "ready");
    expect(inputs().decisions[0]?.answered).toBe(true);
  });

  it("remedies a blocked card when it leaves blocked, not at a later rung that overwrote the ladder's row", () => {
    const t0 = NOW - 6 * HOUR;
    const ladder = new LadderStore(db, () => new Date(clock));
    // Blocked, rewritten five minutes later (back to Ready), blocked again and split three hours after that: the
    // ladder keeps one row per card and situation, so the split's time replaces the rewrite's.
    status(t0, "p#1", "in_progress", "blocked");
    clock = t0 + 5 * MIN;
    ladder.record("p", "p#1", "stalled", "rewrite", "r");
    status(t0 + 5 * MIN, "p#1", "blocked", "ready");
    status(t0 + HOUR, "p#1", "ready", "blocked");
    clock = t0 + 4 * HOUR;
    ladder.record("p", "p#1", "stalled", "split", "r");
    clock = NOW;
    expect(ladder.history("p", "p#1")).toHaveLength(1);
    // The split is applied, but its status change has not reached the log: the second stint is not remedied by it.
    expect(inputs().blocked).toEqual([
      { project: "p", card: "p#1", blockedAt: t0, remediedAt: t0 + 5 * MIN },
      { project: "p", card: "p#1", blockedAt: t0 + HOUR, remediedAt: null },
    ]);
    status(t0 + 4 * HOUR, "p#1", "blocked", "ready");
    expect(inputs().blocked[1]?.remediedAt).toBe(t0 + 4 * HOUR);
  });

  it("remedies a card that stays blocked at the ladder's question to the user", () => {
    status(NOW - 2 * HOUR, "p#1", "in_progress", "blocked");
    clock = NOW - 2 * HOUR + 5 * MIN;
    new LadderStore(db, () => new Date(clock)).record("p", "p#1", "budget_exhausted", "ask", "Retry it?");
    clock = NOW;
    expect(inputs().blocked).toEqual([
      { project: "p", card: "p#1", blockedAt: NOW - 2 * HOUR, remediedAt: NOW - 2 * HOUR + 5 * MIN },
    ]);
  });

  it("keeps the blocked SLO unburned for a card remedied in time that climbed again later", () => {
    const t0 = NOW - 6 * HOUR;
    const ladder = new LadderStore(db, () => new Date(clock));
    status(t0, "p#1", "in_progress", "blocked");
    clock = t0 + 5 * MIN;
    ladder.record("p", "p#1", "stalled", "rewrite", "r");
    status(t0 + 5 * MIN, "p#1", "blocked", "ready");
    status(t0 + HOUR, "p#1", "ready", "blocked");
    clock = t0 + HOUR + 10 * MIN;
    ladder.record("p", "p#1", "stalled", "split", "r");
    status(t0 + HOUR + 10 * MIN, "p#1", "blocked", "ready");
    const slo = computeSlos(inputs(), T).slos.find((s) => s.id === "blocked");
    expect(slo).toMatchObject({ total: 2, bad: 0, burned: false });
  });

  it("excuses a Ready wait while boros was not eating", () => {
    eating(NOW - 2 * HOUR, "eating");
    eating(NOW - 90 * MIN, "idle");
    expect(notEating(db, NOW)).toEqual([
      { from: 0, to: NOW - 2 * HOUR },
      { from: NOW - 90 * MIN, to: null },
    ]);
  });

  it("holds quota out from a refusal until its reset", () => {
    at(NOW - HOUR, {
      kind: "quota.refused",
      project: "",
      card: null,
      actor: "heart",
      data: { runtime: "claude", window: "session", resetsAt: null },
    });
    at(NOW - 30 * MIN, {
      kind: "quota.reset",
      project: "",
      card: null,
      actor: "heart",
      data: { runtime: "claude", window: "session" },
    });
    expect(quotaOut(db, NOW)).toEqual([{ from: NOW - HOUR, to: NOW - 30 * MIN }]);
  });

  it("closes an open refusal when a new one for the same runtime and window replaces it", () => {
    const refused = (when: number, resetsAt: string | null) =>
      at(when, {
        kind: "quota.refused",
        project: "",
        card: null,
        actor: "heart",
        data: { runtime: "claude", window: "session", resetsAt },
      });
    refused(NOW - 2 * HOUR, null);
    refused(NOW - HOUR, new Date(NOW - 30 * MIN).toISOString());
    expect(quotaOut(db, NOW)).toEqual([
      { from: NOW - 2 * HOUR, to: NOW - HOUR },
      { from: NOW - HOUR, to: NOW - 30 * MIN },
    ]);
  });

  it("ends a refusal when the runtime's limits change, which the heart records instead of a reset", () => {
    at(NOW - 2 * HOUR, {
      kind: "quota.refused",
      project: "",
      card: null,
      actor: "heart",
      data: { runtime: "claude", window: "weekly", resetsAt: new Date(NOW + HOUR).toISOString() },
    });
    at(NOW - HOUR, {
      kind: "quota.limits_changed",
      project: "",
      card: null,
      actor: "heart",
      data: { runtime: "claude" },
    });
    expect(quotaOut(db, NOW)).toEqual([{ from: NOW - 2 * HOUR, to: NOW - HOUR }]);
  });

  it("ends a refusal without a reset time at the next heart start, and keeps one with a reset time", () => {
    const refused = (when: number, window: "session" | "weekly", resetsAt: string | null) =>
      at(when, {
        kind: "quota.refused",
        project: "",
        card: null,
        actor: "heart",
        data: { runtime: "claude", window, resetsAt },
      });
    refused(NOW - 3 * HOUR, "session", null);
    refused(NOW - 2 * HOUR, "weekly", new Date(NOW + HOUR).toISOString());
    at(NOW - HOUR, {
      kind: "heart.started",
      project: "",
      card: null,
      actor: "heart",
      data: { version: "v0.4.1" },
    });
    expect(quotaOut(db, NOW)).toEqual([
      { from: NOW - 3 * HOUR, to: NOW - HOUR },
      { from: NOW - 2 * HOUR, to: NOW + HOUR },
    ]);
  });

  it("burns the ready SLO when a card waits Ready while boros eats and nothing runs", () => {
    eating(NOW - 3 * HOUR, "eating");
    status(NOW - 2 * HOUR, "p#1", "backlog", "ready");
    status(NOW - HOUR, "p#1", "ready", "in_progress");
    const ready = computeSlos(inputs(), T).slos.find((s) => s.id === "ready");
    expect(ready).toMatchObject({ total: 1, bad: 1, burned: true });
  });

  it("reads the heart's starts for the release SLO", () => {
    at(NOW - HOUR, {
      kind: "heart.started",
      project: "",
      card: null,
      actor: "heart",
      data: { version: "v0.4.48" },
    });
    expect(inputs().release.starts).toEqual([{ version: "v0.4.48", at: NOW - HOUR }]);
  });
});

describe("board SLO from the recorded listings (boros#1374)", () => {
  const DAY = 24 * HOUR;
  const START = NOW - 7 * DAY;

  /** Records a board listing of `project` at each of `times`, in one transaction. */
  function listed(times: number[], project = "p", into: { db: Db; log: EventLog } = { db, log }): void {
    into.db.tx(() => {
      for (const when of times) {
        clock = when;
        into.log.append({ kind: "board.listed", project: "", card: null, actor: "heart", data: { project } });
      }
    });
    clock = NOW;
  }

  /** Every `step` ms in [from, to). */
  function every(step: number, from: number, to: number): number[] {
    const out: number[] = [];
    for (let t = from; t < to; t += step) out.push(t);
    return out;
  }

  const board = (projects = ["p"], d: Db = db) =>
    computeSlos(
      sloInputs({ db: d, now: () => new Date(NOW), projects: () => projects, releases: () => [] }, T),
      T,
    ).slos.find((s) => s.id === "board");

  it("adds no bad sample for a basked project whose last listing is hours old", () => {
    listed(every(30_000, START - HOUR, NOW - 5 * HOUR), "basked");
    listed(every(30_000, START - HOUR, NOW + 1));
    at(NOW - 5 * HOUR, {
      kind: "eat.changed",
      project: "basked",
      card: null,
      actor: "user",
      data: { state: "paused", reason: "bask" },
    });
    expect(board(["p", "basked"])).toMatchObject({ bad: 0, value: 1, burned: false });
  });

  it("reads 100% for an active project listed every 30 s for the whole window", () => {
    listed(every(30_000, START - HOUR, NOW + 1));
    expect(board()).toMatchObject({ total: 7 * 24 * 60 + 1, bad: 0, value: 1, burned: false });
  });

  it("counts about ten bad minute-samples when the listing stalls for ten minutes", () => {
    const stall = NOW - 2 * DAY;
    listed([...every(30_000, START - HOUR, stall), ...every(30_000, stall + 10 * MIN, NOW + 1)]);
    const slo = board();
    expect(slo?.bad).toBeGreaterThanOrEqual(9);
    expect(slo?.bad).toBeLessThanOrEqual(11);
  });

  it("no longer counts a stall older than the window", () => {
    const stall = START - DAY;
    listed([...every(30_000, stall - HOUR, stall), ...every(30_000, stall + 10 * HOUR, NOW + 1)]);
    expect(board()).toMatchObject({ bad: 0, value: 1 });
  });

  it("gives the same result after a restart, from the same recorded history", () => {
    const file = join(tempDir("slo-board"), "state.db");
    const first = new Db(file);
    const stall = NOW - DAY;
    listed([...every(30_000, START - HOUR, stall), ...every(30_000, stall + 30 * MIN, NOW + 1)], "p", {
      db: first,
      log: new EventLog(first, { now: () => new Date(clock) }),
    });
    const before = board(["p"], first);
    first.close();
    const reopened = new Db(file);
    const after = board(["p"], reopened);
    reopened.close();
    expect(before?.bad).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it("excludes the minutes inside an offline interval", () => {
    const stall = NOW - 2 * DAY;
    listed([...every(30_000, START - HOUR, stall), ...every(30_000, stall + HOUR, NOW + 1)]);
    const connectivity = (when: number, state: "online" | "offline") =>
      at(when, { kind: "connectivity.changed", project: "", card: null, actor: "heart", data: { state } });
    connectivity(stall, "offline");
    connectivity(stall + HOUR, "online");
    expect(board()).toMatchObject({ total: 7 * 24 * 60 + 1 - 60, bad: 0 });
  });
});

describe("CI infrastructure failures in the SLO samples (boros#1451)", () => {
  /** A stop of `card` for `cause` recorded at `when`, as the runner records it with the blocked status. */
  function stop(when: number, card: string, cause: string): void {
    new CardStops(db, () => new Date(when)).record("p", card, cause, "why", { kind: "digest", why: "x" });
  }

  it("leaves a card blocked for CI infrastructure out of the blocked SLO", () => {
    const t0 = NOW - 3 * HOUR;
    stop(t0, "p#1", "ci_infrastructure");
    status(t0, "p#1", "merging", "blocked");
    stop(t0 + 10 * MIN, "p#2", "ci_cancelled");
    status(t0 + 10 * MIN, "p#2", "merging", "blocked");
    expect(inputs().blocked).toEqual([]);
    const slo = computeSlos(inputs(), T).slos.find((s) => s.id === "blocked");
    expect(slo?.bad ?? 0).toBe(0);
  });

  it("still counts a card blocked for a code failure, also after an earlier infrastructure stop", () => {
    const t0 = NOW - 3 * HOUR;
    stop(t0, "p#1", "ci_infrastructure");
    status(t0, "p#1", "merging", "blocked");
    status(t0 + 5 * MIN, "p#1", "blocked", "ready");
    stop(t0 + HOUR, "p#1", "ci_failed");
    status(t0 + HOUR, "p#1", "merging", "blocked");
    expect(inputs().blocked).toEqual([{ project: "p", card: "p#1", blockedAt: t0 + HOUR, remediedAt: null }]);
  });
});

describe("parseTagDates", () => {
  it("reads version tags with their dates and skips other lines", () => {
    expect(parseTagDates("v0.4.1 2026-12-12T10:00:00-03:00\nnightly 2026-12-12T10:00:00Z\n\n")).toEqual([
      { version: "v0.4.1", at: Date.parse("2026-12-12T13:00:00Z") },
    ]);
  });
});
