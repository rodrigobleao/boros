import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import {
  LOOP_CAP,
  nextWakeup,
  PARK_AFTER_MS,
  type QuotaWakeup,
  QuotaWakeups,
  quotaBackoffMs,
} from "./wakeups";

const T0 = new Date("2026-12-05T13:30:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const HOUR = 3_600_000;

function store(now: () => Date = () => T0, db = new Db(":memory:")) {
  return new QuotaWakeups(db, now);
}

const pause = (extra: Partial<QuotaWakeup> = {}) => ({
  project: "app",
  card: "APP-1",
  runtime: "fake" as const,
  window: "session" as const,
  wakeAt: at(HOUR).toISOString(),
  parked: false,
  attempts: 0,
  loops: 0,
  ...extra,
});

describe("quota wake-ups", () => {
  it("stores an absolute UTC wake time and holds the card until it", () => {
    const s = store();
    s.schedule(pause({ wakeAt: "2026-12-05T11:30:00-03:00" }));
    expect(s.get("app", "APP-1")?.wakeAt).toBe("2026-12-05T14:30:00.000Z");
    expect(s.holding("app", "APP-1", at(HOUR - 1))).not.toBeNull();
    expect(s.holding("app", "APP-1", at(HOUR))).toBeNull();
    expect(s.due(at(HOUR - 1))).toEqual([]);
    expect(s.due(at(HOUR)).map((w) => w.card)).toEqual(["APP-1"]);
  });

  it("is consumed once, and only once it is due", () => {
    const s = store();
    s.schedule(pause());
    expect(s.consume("app", "APP-1", at(HOUR - 1))).toBe(false);
    expect(s.consume("app", "APP-1", at(HOUR))).toBe(true);
    expect(s.consume("app", "APP-1", at(HOUR + 1))).toBe(false);
    expect(s.get("app", "APP-1")?.consumedAt).toBe(at(HOUR).toISOString());
    expect(s.due(at(2 * HOUR))).toEqual([]);
  });

  it("lets exactly one of two hearts consume the same due wake-up", () => {
    const file = join(tempDir("wakeups"), "state.db");
    const a = store(() => at(HOUR), new Db(file));
    const b = store(() => at(HOUR), new Db(file));
    a.schedule(pause());
    const results = [a.consume("app", "APP-1"), b.consume("app", "APP-1")];
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("makes matching wake-ups due at once on a reset or a resume", () => {
    const s = store();
    s.schedule(pause({ wakeAt: at(5 * HOUR).toISOString() }));
    s.schedule(pause({ card: "APP-2", window: "weekly", wakeAt: at(5 * HOUR).toISOString() }));
    s.schedule(pause({ project: "other", card: "OTH-1", wakeAt: at(5 * HOUR).toISOString() }));
    expect(s.makeDue({ runtime: "fake", window: "session" }).map((w) => w.card)).toEqual(["APP-1", "OTH-1"]);
    expect(s.due().map((w) => w.card)).toEqual(["APP-1", "OTH-1"]);
    expect(s.makeDue({ project: "app" }).map((w) => w.card)).toEqual(["APP-1", "APP-2"]);
    expect(s.due().map((w) => w.card)).toEqual(["APP-1", "APP-2", "OTH-1"]);
  });

  it("forgets the card's episode when cleared", () => {
    const s = store();
    s.schedule(pause());
    s.clear("app", "APP-1");
    expect(s.get("app", "APP-1")).toBeNull();
  });
});

describe("the next wake-up after a refusal", () => {
  const base = { now: T0, retryMs: 30 * 60_000, marginMs: 60_000, turnMs: 0, tokens: 0, random: () => 0.5 };
  const resumed = (ms: number, extra: Partial<QuotaWakeup> = {}): QuotaWakeup => ({
    ...pause(),
    createdAt: at(-HOUR).toISOString(),
    consumedAt: at(-ms).toISOString(),
    ...extra,
  });

  it("waits for the known reset plus the margin, or the next retry if it comes first", () => {
    expect(nextWakeup({ ...base, previous: null, resetsAt: at(10 * 60_000).toISOString() })).toEqual({
      kind: "wait",
      wakeAt: at(11 * 60_000),
      parked: false,
      attempts: 0,
      loops: 0,
    });
    const far = nextWakeup({ ...base, previous: null, resetsAt: at(3 * HOUR).toISOString() });
    expect(far).toMatchObject({ kind: "wait", wakeAt: at(30 * 60_000), parked: false });
  });

  it("parks the card until a reset more than 24 h away", () => {
    const resetsAt = at(PARK_AFTER_MS + HOUR).toISOString();
    expect(nextWakeup({ ...base, previous: null, resetsAt })).toMatchObject({
      kind: "wait",
      wakeAt: new Date(Date.parse(resetsAt) + 60_000),
      parked: true,
    });
  });

  it("backs off with 0-60 s of jitter when a resumed turn is refused at once, without counting a loop", () => {
    const previous = resumed(1_000, { attempts: 2, loops: 1 });
    const low = nextWakeup({ ...base, previous, resetsAt: null, retryMs: 0, random: () => 0 });
    const high = nextWakeup({ ...base, previous, resetsAt: null, retryMs: 0, random: () => 0.999 });
    expect(low).toEqual({
      kind: "wait",
      wakeAt: at(quotaBackoffMs(3)),
      parked: false,
      attempts: 3,
      loops: 1,
    });
    expect(high.kind === "wait" && high.wakeAt.getTime() - T0.getTime() - quotaBackoffMs(3)).toBeLessThan(
      60_000,
    );
    expect(high.kind === "wait" && high.wakeAt.getTime() - T0.getTime() - quotaBackoffMs(3)).toBeGreaterThan(
      59_000,
    );
  });

  it("counts a resume refused within a minute as a loop and blocks at the cap", () => {
    const ran = { ...base, resetsAt: null, turnMs: 30_000 };
    expect(nextWakeup({ ...ran, previous: resumed(30_000, { loops: 0 }) })).toMatchObject({ loops: 1 });
    expect(nextWakeup({ ...ran, previous: resumed(30_000, { loops: LOOP_CAP - 1 }) })).toEqual({
      kind: "loop",
      loops: LOOP_CAP,
    });
  });

  it("starts the loop count again after a resume that ran a minute or more", () => {
    const ran = { ...base, resetsAt: null, turnMs: 90_000 };
    expect(nextWakeup({ ...ran, previous: resumed(90_000, { loops: 2 }) })).toMatchObject({
      kind: "wait",
      loops: 0,
    });
  });
});
