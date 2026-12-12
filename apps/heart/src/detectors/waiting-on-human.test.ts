import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import type { CardStop, TickInput, WaitFacts, WaitingCase } from "./input";
import { DetectorRegistry } from "./registry";
import { waitingOnHumanDetector } from "./waiting-on-human";

const MINUTE = 60_000;
const START = Date.parse("2026-12-11T10:00:00Z");
const project = { slug: "app" } as Project;

const card = (id: string, status: Card["status"]) =>
  Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-11T00:00:00Z", status });

const stop = (stoppedAt: string, over: Partial<CardStop> = {}): CardStop => ({
  cause: "fang_blocked",
  reason: "the migration helper is missing",
  stoppedAt,
  note: null,
  ladderAt: "2026-12-11T12:00:00.000Z",
  ...over,
});

/** The detector in a registry, with the heart's facts as plain values a test changes. */
function setup(cards: Card[], facts: Partial<WaitFacts> = {}) {
  let now = START;
  let current: WaitFacts = {
    eat: "idle",
    running: 0,
    retrying: new Set(),
    quotaHeld: new Set(),
    stops: new Map(),
    ready: [],
    question: () => null,
    hold: () => null,
    ...facts,
  };
  const claimed = new Set<string>();
  const acted: WaitingCase[][] = [];
  const registry = new DetectorRegistry<TickInput>(() => {}).register(
    waitingOnHumanDetector(
      {
        knownCards: () => cards,
        waitFacts: () => current,
        claimWaiting: (key) => {
          if (claimed.has(key)) return false;
          claimed.add(key);
          return true;
        },
        actOnWaiting: (_project, cases) => acted.push(cases),
      },
      () => ({ minutes: 15 }),
    ),
  );
  const tick = (minutes: number, over: Partial<TickInput> = {}) => {
    now += minutes * MINUTE;
    return registry.run({
      now: new Date(now),
      events: [],
      projects: [project],
      cardsBy: new Map([["app", cards]]),
      holding: false,
      online: true,
      load: { cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0 },
      ...over,
    });
  };
  return {
    tick,
    acted,
    claimed,
    facts: (f: Partial<WaitFacts>) => {
      current = { ...current, ...f };
    },
  };
}

describe("waiting on a human (HEART-155)", () => {
  it("wakes the head for a card blocked past the threshold with its stop reason, recovery plan and what it waits for", () => {
    const t = setup([card("APP-1", "blocked")], {
      stops: new Map([["APP-1", stop("2026-12-11T10:00:00.000Z")]]),
    });
    expect(t.tick(14).raised).toEqual([]);
    expect(t.acted).toEqual([]);
    const pass = t.tick(1);
    expect(pass.raised).toMatchObject([
      { detector: "waiting-on-human", key: "app/APP-1", card: "APP-1", severity: "warning" },
    ]);
    expect(t.acted).toHaveLength(1);
    expect(t.acted[0]).toMatchObject([
      {
        project: "app",
        card: "APP-1",
        state: "blocked",
        minutes: 15,
        stopReason: "cause fang_blocked: the migration helper is missing",
        plan: "no automatic retry; the autopilot's escalation ladder climbs it from 2026-12-11T12:00:00.000Z",
        waitsFor: "a person to retry, rewrite, split or cancel it",
        heartCause: false,
      },
    ]);
  });

  it("wakes the head for a card in needs_decision past the threshold, timed from when it was first seen", () => {
    const t = setup([card("APP-1", "needs_decision")], { question: () => "Which database?" });
    t.tick(0);
    t.tick(14);
    expect(t.acted).toEqual([]);
    t.tick(1);
    expect(t.acted[0]).toMatchObject([
      {
        card: "APP-1",
        state: "needs_decision",
        stopReason: "its fang asked: Which database?",
        waitsFor: "an answer to its question",
        heartCause: false,
      },
    ]);
  });

  it("wakes the head for an eating project with Ready cards and nothing running", () => {
    const ready = card("APP-2", "ready");
    const t = setup([ready], {
      eat: "eating",
      ready: [ready],
      hold: () => "a contract no open card produces",
    });
    t.tick(0);
    t.tick(15);
    expect(t.acted[0]).toMatchObject([
      {
        card: null,
        state: "idle",
        plan: "none by itself: APP-2 waits because a contract no open card produces",
        heartCause: false,
      },
    ]);
  });

  it("leaves alone a project that does not eat, or that has something running", () => {
    const ready = card("APP-2", "ready");
    const paused = setup([ready], { eat: "paused", ready: [ready] });
    paused.tick(0);
    paused.tick(60);
    expect(paused.acted).toEqual([]);
    const busy = setup([ready], { eat: "eating", running: 1, ready: [ready] });
    busy.tick(0);
    busy.tick(60);
    expect(busy.acted).toEqual([]);
  });

  it("raises nothing while an automatic retry, a quota pause or an update is pending", () => {
    const blocked = card("APP-1", "blocked");
    const ready = card("APP-2", "ready");
    const retry = setup([blocked, ready], { eat: "eating", ready: [ready], retrying: new Set(["APP-1"]) });
    retry.tick(0);
    expect(retry.tick(60).raised).toEqual([]);
    const quota = setup([blocked, ready], { eat: "eating", ready: [ready], quotaHeld: new Set(["APP-1"]) });
    quota.tick(0);
    expect(quota.tick(60).raised).toEqual([]);
    const update = setup([blocked], { stops: new Map([["APP-1", stop("2026-12-11T09:00:00.000Z")]]) });
    expect(update.tick(60, { holding: true }).raised).toEqual([]);
    expect(update.acted).toEqual([]);
  });

  it("acts on each case once, not every tick, and never again once it was claimed before a restart", () => {
    const blocked = [card("APP-1", "blocked")];
    const stops = new Map([["APP-1", stop("2026-12-11T09:00:00.000Z")]]);
    const t = setup(blocked, { stops });
    t.tick(0);
    t.tick(1);
    t.tick(30);
    expect(t.acted).toHaveLength(1);
    // A restart: a fresh detector, the claim kept by the heart.
    const again = setup(blocked, { stops });
    for (const key of t.claimed) again.claimed.add(key);
    again.tick(0);
    again.tick(5);
    expect(again.acted).toEqual([]);
  });

  it("acts again on a later stop of the same card", () => {
    const blocked = [card("APP-1", "blocked")];
    const t = setup(blocked, { stops: new Map([["APP-1", stop("2026-12-11T09:00:00.000Z")]]) });
    t.tick(0);
    t.facts({ stops: new Map([["APP-1", stop("2026-12-11T10:30:00.000Z")]]) });
    t.tick(45);
    expect(t.acted.flat().map((c) => c.since)).toEqual([
      "2026-12-11T09:00:00.000Z",
      "2026-12-11T10:30:00.000Z",
    ]);
  });

  it("reads the stored cards of a project the tick did not read because it does not eat", () => {
    const t = setup([card("APP-1", "blocked")], {
      stops: new Map([["APP-1", stop("2026-12-11T09:00:00.000Z")]]),
    });
    t.tick(0, { cardsBy: new Map() });
    expect(t.acted.flat().map((c) => c.card)).toEqual(["APP-1"]);
  });

  it("is quiet once the state ends", () => {
    const blocked = card("APP-1", "blocked");
    const cards = [blocked];
    const t = setup(cards, { stops: new Map([["APP-1", stop("2026-12-11T09:00:00.000Z")]]) });
    expect(t.tick(0).raised).toHaveLength(1);
    cards[0] = { ...blocked, status: "ready" };
    expect(t.tick(1).cleared.map((s) => s.key)).toEqual(["app/APP-1"]);
  });

  it("marks the heart as the cause when nothing a person did explains the wait", () => {
    const ready = card("APP-3", "ready");
    const t = setup([card("APP-1", "blocked"), card("APP-2", "needs_decision"), ready], {
      eat: "eating",
      ready: [ready],
      question: () => null,
    });
    t.tick(0);
    const pass = t.tick(15);
    expect(pass.raised.every((s) => s.severity === "critical")).toBe(true);
    expect(t.acted[0]?.map((c) => [c.card, c.state, c.heartCause])).toEqual([
      ["APP-1", "blocked", true],
      ["APP-2", "needs_decision", true],
      [null, "idle", true],
    ]);
  });
});

describe("waiting on a human leaves the user's eat state alone (FIX-232)", () => {
  it.each(["idle", "finished", "paused"] as const)(
    "raises nothing for a project whose eat is %s with Ready cards and nothing running",
    (eat) => {
      const ready = card("APP-2", "ready");
      const t = setup([ready], { eat, ready: [ready] });
      t.tick(0);
      expect(t.tick(24 * 60).raised).toEqual([]);
      expect(t.acted).toEqual([]);
    },
  );

  it("raises nothing for an eat paused for quota while the pause holds its Ready cards", () => {
    const ready = card("APP-2", "ready");
    const t = setup([ready], {
      eat: "quota",
      ready: [ready],
      hold: () => "the eat is paused for quota: it resumes by itself once the window has room",
    });
    t.tick(0);
    expect(t.tick(60).raised).toEqual([]);
    expect(t.acted).toEqual([]);
  });

  it("wakes the head for an eat paused for quota whose Ready cards could start", () => {
    const ready = card("APP-2", "ready");
    const t = setup([ready], { eat: "quota", ready: [ready] });
    t.tick(0);
    t.tick(15);
    expect(t.acted[0]).toMatchObject([
      {
        card: null,
        state: "idle",
        stopReason: "its eat is paused for quota while Ready cards (APP-2) could start",
        waitsFor: "the quota pause to end",
        heartCause: true,
      },
    ]);
  });
});
