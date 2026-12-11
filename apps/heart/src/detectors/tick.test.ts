import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type BreakerView, Card, type Project, SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import { IdleAnomalyCheck, type IdleOutcome } from "../autopilot/anomaly";
import { CARD_STALL_MINUTES, CardStallWatch } from "../autopilot/stall";
import { Db } from "../db/database";
import { heartDetectors, type TickDetectorDeps, type TickInput } from "./index";

const MINUTE = 60_000;
const project = { slug: "app" } as Project;
const defaults = SettingsSchema.shape.detectors.parse(undefined);
const settings = () => defaults;
const CLOSED: BreakerView = { state: "closed", cause: null, openedAt: null, halfOpenAt: null, trial: null };

/** The registry over the real stall watch and idle check, with fakes for what the heart does. */
function setup() {
  let now = Date.parse("2026-12-10T10:00:00Z");
  const clock = () => new Date(now);
  const card = Card.parse({
    ...newCard("APP-1"),
    project: "app",
    createdAt: "2026-12-10T00:00:00Z",
    status: "in_progress",
  });
  let marker = "m0";
  const acted: string[] = [];
  const stalls = new CardStallWatch({
    db: new Db(":memory:"),
    now: clock,
    progress: () => marker,
    waiting: () => null,
    nudge: () => acted.push("nudge"),
    killAndResume: () => acted.push("kill-and-resume"),
    escalate: () => acted.push("escalate"),
  });
  const idle = new IdleAnomalyCheck(clock);
  let idleOutcome: IdleOutcome | null = null;
  let breaker = CLOSED;
  const deps: TickDetectorDeps = {
    watchStalls: (p) => stalls.check(p, [card]),
    progressed: (p, c, at) => stalls.progressedSince(p, c, at),
    checkIdle: () => (idleOutcome ? [idleOutcome] : []),
    idleHolds: (p) => idle.holds(p),
    breaker: () => breaker,
    knownCards: () => [],
    waitFacts: () => ({
      eat: "idle",
      running: 0,
      retrying: new Set(),
      quotaHeld: new Set(),
      stops: new Map(),
      ready: [],
      question: () => null,
      hold: () => null,
    }),
    claimWaiting: () => true,
    actOnWaiting: () => {},
  };
  const problems: string[] = [];
  const registry = heartDetectors(deps, settings, (_e, where) => problems.push(where));
  const tick = (minutes: number, over: Partial<TickInput> = {}) => {
    now += minutes * MINUTE;
    return registry.run({
      now: clock(),
      events: [],
      projects: [project],
      cardsBy: new Map(),
      holding: false,
      online: true,
      load: { cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0 },
      ...over,
    });
  };
  return {
    registry,
    problems,
    acted,
    tick,
    progress: (m: string) => {
      marker = m;
    },
    idle: (o: IdleOutcome | null) => {
      idleOutcome = o;
    },
    breaker: (v: BreakerView) => {
      breaker = v;
    },
  };
}

describe("the existing checks through the registry", () => {
  it("runs the stall watch, the idle check and the breakers first, then the event detectors, then waiting on a human", () => {
    expect(setup().registry.names()).toEqual([
      "stalls",
      "idle",
      "breakers",
      "throughput",
      "bursts",
      "shared-causes",
      "flapping",
      "waiting-on-human",
    ]);
  });

  it("raises one stall signal per card across its ladder steps, quiet once it progresses", () => {
    const t = setup();
    t.tick(0);
    const nudge = t.tick(CARD_STALL_MINUTES);
    expect(nudge.raised).toMatchObject([{ detector: "stalls", key: "app/APP-1", severity: "warning" }]);
    expect(t.tick(CARD_STALL_MINUTES).raised).toEqual([]);
    expect(t.acted).toEqual(["nudge", "kill-and-resume"]);
    expect(t.tick(CARD_STALL_MINUTES).raised).toEqual([]);
    expect(t.registry.open()).toMatchObject([{ key: "app/APP-1", severity: "critical" }]);
    t.progress("m1");
    expect(t.tick(1).cleared.map((s) => s.key)).toEqual(["app/APP-1"]);
  });

  it("leaves the stall watch alone while offline", () => {
    const t = setup();
    t.tick(0, { online: false });
    t.tick(5 * CARD_STALL_MINUTES, { online: false });
    expect(t.acted).toEqual([]);
  });

  it("raises the idle check's bug as a critical signal, and nothing for an explained wait", () => {
    const t = setup();
    t.idle({ project: "app", outcome: "explained", why: [{ card: "APP-1", why: "offline" }] });
    expect(t.tick(0).raised.filter((s) => s.detector === "idle")).toEqual([]);
    t.idle({ project: "app", outcome: "bug", cards: ["APP-1"] });
    expect(t.tick(0).raised.filter((s) => s.detector === "idle")).toMatchObject([
      { key: "app", severity: "critical" },
    ]);
    // The anomaly no longer holds (the idle check saw no sample of it): quiet.
    t.idle(null);
    expect(t.tick(1).cleared.map((s) => s.detector)).toEqual(["idle"]);
  });

  it("raises an open breaker once, quiet when it closes", () => {
    const t = setup();
    const open: BreakerView = {
      state: "open",
      cause: "3 consecutive red CI runs",
      openedAt: "2026-12-10T10:00:00Z",
      halfOpenAt: "2026-12-10T10:30:00Z",
      trial: null,
    };
    t.breaker(open);
    expect(t.tick(0).raised).toMatchObject([{ detector: "breakers", key: "app", severity: "critical" }]);
    t.breaker({ ...open, state: "half_open" });
    expect(t.tick(1).raised).toEqual([]);
    t.breaker(CLOSED);
    expect(t.tick(1).cleared.map((s) => s.detector)).toEqual(["breakers"]);
  });
});

const here = import.meta.dirname;

describe("what the detectors may reach", () => {
  it("imports no model, session, runtime or network code", () => {
    const allowed = [
      /^@boros\/shared$/,
      /^\.\/[a-z-]+$/,
      /^\.\.\/autopilot\/(anomaly|stall)$/,
      /^\.\.\/scheduler\/parallel$/,
      /^\.\.\/db\/database$/,
      /^\.\.\/events\/log$/,
    ];
    for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
      const source = readFileSync(join(here, file), "utf8");
      for (const [, spec] of source.matchAll(/from "([^"]+)"/g))
        expect(
          allowed.some((a) => a.test(spec ?? "")),
          `${file} imports ${spec}`,
        ).toBe(true);
    }
  });

  it("is one call in the heart's tick, which replaces the stall watch's and the idle check's", () => {
    const tick = readFileSync(join(here, "../heart/scheduling.ts"), "utf8");
    expect(tick.match(/this\.detect\(/g)).toHaveLength(1);
    expect(tick).not.toMatch(/this\.(watchStalls|checkIdle)\(/);
  });
});
