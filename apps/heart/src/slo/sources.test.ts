import type { CardStatus, NewEvent } from "@boros/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import type { SloThresholds } from "./slo";
import { computeSlos } from "./slo";
import { notEating, parseTagDates, quotaOut, sloInputs } from "./sources";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-13T12:00:00.000Z");

const T: SloThresholds = {
  windowDays: 7,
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

  it("remedies a blocked card at its first escalation ladder step", () => {
    status(NOW - 2 * HOUR, "p#1", "in_progress", "blocked");
    db.run(
      "INSERT INTO autopilot_ladder (project, card_id, situation, step, climbed_at, reason) VALUES ('p', 'p#1', 'blocked', 'retry', ?, 'r')",
      new Date(NOW - 2 * HOUR + 5 * MIN).toISOString(),
    );
    expect(inputs().blocked).toEqual([
      { project: "p", card: "p#1", blockedAt: NOW - 2 * HOUR, remediedAt: NOW - 2 * HOUR + 5 * MIN },
    ]);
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

  it("burns the ready SLO when a card waits Ready while boros eats and nothing runs", () => {
    eating(NOW - 3 * HOUR, "eating");
    status(NOW - 2 * HOUR, "p#1", "backlog", "ready");
    status(NOW - HOUR, "p#1", "ready", "in_progress");
    const ready = computeSlos(inputs(), T).slos.find((s) => s.id === "ready");
    expect(ready).toMatchObject({ total: 1, bad: 1, burned: true });
  });

  it("samples the board from each project's last listing", () => {
    db.kvSet("cards-listed:p", new Date(NOW - 5 * MIN).toISOString());
    expect(inputs({ projects: ["p", "q"] }).board.samples).toEqual([
      { project: "p", at: NOW, listedAt: NOW - 5 * MIN },
      { project: "q", at: NOW, listedAt: null },
    ]);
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

describe("parseTagDates", () => {
  it("reads version tags with their dates and skips other lines", () => {
    expect(parseTagDates("v0.4.1 2026-12-12T10:00:00-03:00\nnightly 2026-12-12T10:00:00Z\n\n")).toEqual([
      { version: "v0.4.1", at: Date.parse("2026-12-12T13:00:00Z") },
    ]);
  });
});
