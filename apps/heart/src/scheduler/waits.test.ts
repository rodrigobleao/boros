import { describe, expect, it } from "vitest";
import {
  breakerRemedy,
  errorBudgetRemedy,
  holdLine,
  holdText,
  IdleLedger,
  idleAlertText,
  idleMinutesText,
  mainRedRemedy,
  readHoldReport,
  sharedFileRemedy,
  specRemedy,
} from "./waits";

function memoryStore() {
  const kv = new Map<string, string>();
  return {
    kv,
    store: { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => kv.set(k, v) },
  };
}

const at = (minute: number) => new Date(Date.parse("2026-12-18T10:00:00Z") + minute * 60_000);

describe("each hold declares its remedy (boros#1424)", () => {
  it("error budget: fix cards merging, in flight while a fix card runs or can start", () => {
    expect(errorBudgetRemedy([{ id: "FIX-1", status: "ready", running: false }])).toEqual({
      by: "fix cards merging (FIX-1) and the burn recovering",
      at: "unknown",
      inFlight: true,
    });
    expect(errorBudgetRemedy([{ id: "FIX-1", status: "blocked", running: false }])).toMatchObject({
      at: "unknown",
      inFlight: false,
    });
  });

  it("circuit breaker: the half-open try at halfOpenAt, none possible without one", () => {
    expect(breakerRemedy({ state: "open", halfOpenAt: "2026-12-18T11:00:00Z", trial: null })).toEqual({
      by: "the breaker's half-open try",
      at: "2026-12-18T11:00:00Z",
      inFlight: true,
    });
    expect(breakerRemedy({ state: "open", halfOpenAt: null, trial: null })).toEqual({
      by: "someone closing the breaker",
      at: "unknown",
      inFlight: false,
    });
    expect(
      breakerRemedy({
        state: "half_open",
        halfOpenAt: null,
        trial: "APP-2",
        trialStatus: "blocked",
        trialRunning: false,
      }),
    ).toEqual({ by: "APP-2 (the half-open try) passing CI", at: "unknown", inFlight: false });
    expect(
      breakerRemedy({ state: "half_open", halfOpenAt: null, trial: "APP-2", trialStatus: "in_progress" })
        .inFlight,
    ).toBe(true);
  });

  it("main red: its critical fix merging, in flight while the fix is filed, runs or can start", () => {
    expect(mainRedRemedy({ fixCard: null })).toEqual({
      by: "its critical fix, being filed, merging",
      at: "unknown",
      inFlight: true,
    });
    expect(mainRedRemedy({ fixCard: "FIX-9", fixStatus: "review" })).toEqual({
      by: "FIX-9 (its critical fix) merging",
      at: "unknown",
      inFlight: true,
    });
    expect(mainRedRemedy({ fixCard: "FIX-9", fixStatus: "done" }).inFlight).toBe(false);
  });

  it("shared file: the holding cards ending, gone once a holder's run no longer goes on", () => {
    expect(sharedFileRemedy([{ id: "APP-1", status: "in_progress", running: true }])).toEqual({
      by: "APP-1 ending",
      at: "unknown",
      inFlight: true,
    });
    expect(sharedFileRemedy([{ id: "APP-1", status: "done", running: false }]).inFlight).toBe(false);
  });

  it("spec: the spec folder reaching the default branch, in flight while checked or written", () => {
    expect(specRemedy("specs/001-x", "unknown", null).inFlight).toBe(true);
    expect(specRemedy("specs/001-x", "missing", "APP-3")).toEqual({
      by: "APP-3 merging specs/001-x",
      at: "unknown",
      inFlight: true,
    });
    expect(specRemedy("specs/001-x", "missing", null)).toEqual({
      by: "specs/001-x reaching the default branch",
      at: "unknown",
      inFlight: false,
    });
  });

  it("says in a hold's reason that it degrades to one slot when nothing is fixing it", () => {
    const remedy = { by: "someone closing the breaker", at: "unknown", inFlight: false };
    expect(holdText("circuit breaker: open", remedy)).toBe(
      "circuit breaker: open; ends with someone closing the breaker, at an unknown time; nothing is fixing it now, so it degrades to one slot",
    );
    expect(holdText("circuit breaker: open", { ...remedy, at: "2026-12-18T11:00:00Z", inFlight: true })).toBe(
      "circuit breaker: open; ends with someone closing the breaker, at 2026-12-18T11:00:00Z",
    );
  });

  it("never degrades a spec hold: it says its cards cannot start without the spec", () => {
    const line = holdLine({
      kind: "spec",
      reason: "its spec specs/001-x is not on web's default branch",
      remedy: specRemedy("specs/001-x", "missing", null),
      cards: ["APP-4"],
    });
    expect(line).toBe(
      "spec (APP-4): its spec specs/001-x is not on web's default branch; ends with specs/001-x reaching the default branch, at an unknown time; nothing is writing it now, and its cards cannot start without it",
    );
  });

  it("reads a stored hold report and names its cards in a hold's line", () => {
    const hold = {
      kind: "main-red" as const,
      reason: "main of web is red",
      remedy: { by: "FIX-9 (its critical fix) merging", at: "unknown", inFlight: true },
      cards: ["APP-1", "APP-2"],
    };
    const report = readHoldReport(JSON.stringify({ at: "2026-12-18T10:00:00Z", holds: [hold] }));
    expect(report?.holds).toEqual([hold]);
    expect(readHoldReport("not json")).toBeNull();
    expect(holdLine(hold)).toBe(
      "main red (APP-1, APP-2): main of web is red; ends with FIX-9 (its critical fix) merging, at an unknown time",
    );
  });
});

describe("idle ledger (boros#1424)", () => {
  it("alerts once per idle stretch, after idleAlertMinutes, with each hold and how long it held", () => {
    const { store } = memoryStore();
    const ledger = new IdleLedger(store);
    const idle = [{ project: "app", causes: ["main red"] }];
    expect(ledger.observe(idle, at(0), 15)).toEqual([]);
    expect(ledger.observe(idle, at(10), 15)).toEqual([]);
    const alerts = ledger.observe([{ project: "app", causes: ["main red", "shared file"] }], at(15), 15);
    expect(alerts).toEqual([
      {
        project: "app",
        since: at(0).toISOString(),
        minutes: 15,
        holds: [
          { cause: "main red", minutes: 15 },
          { cause: "shared file", minutes: 5 },
        ],
      },
    ]);
    expect(idleAlertText(alerts[0] as (typeof alerts)[number])).toContain(
      "main red 15 min, shared file 5 min",
    );
    expect(ledger.observe(idle, at(30), 15)).toEqual([]);
  });

  it("begins a new stretch once a card starts", () => {
    const ledger = new IdleLedger(memoryStore().store);
    const idle = [{ project: "app", causes: [] }];
    ledger.observe(idle, at(0), 15);
    ledger.observe(idle, at(15), 15);
    ledger.started("app");
    expect(ledger.observe(idle, at(16), 15)).toEqual([]);
    expect(ledger.observe(idle, at(31), 15)).toHaveLength(1);
  });

  it("accrues the day's idle minutes by hold cause", () => {
    const { store } = memoryStore();
    const ledger = new IdleLedger(store);
    ledger.observe([{ project: "app", causes: ["circuit breaker"] }], at(0), 15);
    ledger.observe([{ project: "app", causes: ["circuit breaker"] }], at(20), 15);
    ledger.observe([{ project: "app", causes: ["circuit breaker", "spec"] }], at(30), 15);
    const m = ledger.minutes("app");
    expect(m).toEqual({ day: "2026-12-18", byCause: { "circuit breaker": 30, spec: 10 } });
    expect(idleMinutesText(m as NonNullable<typeof m>)).toBe(
      "Idle with Ready work on 2026-12-18, by hold cause: circuit breaker 30 min, spec 10 min",
    );
  });
});
