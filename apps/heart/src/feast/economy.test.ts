import { join } from "node:path";
import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { UsageLedger } from "../usage/ledger";
import { Economy, heldOnlyUntil } from "./economy";
import { SESSION_PHRASES, WEEKLY_PHRASES } from "./reset-phrases";
import { UsageTracker } from "./usage";

const brain = join(import.meta.dirname, "../../../../brain");
const NOW = new Date("2026-12-05T13:30:00Z");

function setup(resetsAt: string) {
  const home = tempDir("economy");
  const db = new Db(":memory:");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  // Eats alone: self-consumption, on by default, would make every project hungry.
  settings.update({ selfConsumption: { mode: "off" } });
  const now = () => NOW;
  const usage = new UsageTracker(db, new Hub(), () => {}, now);
  const economy = new Economy({ db, settings, usage, notify: () => {}, now });
  // The last reading of the session window, taken when it was used up.
  usage.onRateLimit(economy.runtime(), {
    type: "rate_limit",
    window: "session",
    windowMinutes: 300,
    utilization: 1,
    resetsAt,
    rejected: true,
    source: "refusal",
  });
  return economy;
}

describe("an eat paused when the quota was used up", () => {
  it("resumes once the window has reset, though no agent ran to report it", () => {
    const economy = setup("2026-12-05T11:40:00Z");
    economy.setEat("app", "paused", "usage");
    economy.assess(["app"], 0);
    expect(economy.eatState("app").state).toBe("eating");
  });

  it("stays paused while the window has not reset", () => {
    const economy = setup("2026-12-05T15:00:00Z");
    economy.setEat("app", "paused", "usage");
    economy.assess(["app"], 0);
    expect(economy.eatState("app").state).toBe("paused");
  });

  it("is not paused again by a reading from a window that already reset", () => {
    const economy = setup("2026-12-05T11:40:00Z");
    economy.setEat("app", "eating", null);
    economy.assess(["app"], 0);
    expect(economy.eatState("app").state).toBe("eating");
  });
});

describe("usage across a restart of the heart", () => {
  it("keeps the last reading, so an eat paused before the restart resumes after the reset", () => {
    const home = tempDir("economy");
    const db = new Db(":memory:");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    const now = () => NOW;
    const before = new UsageTracker(db, new Hub(), () => {}, now);
    const runtime = new Economy({ db, settings, usage: before, notify: () => {}, now }).runtime();
    before.onRateLimit(runtime, {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: "2026-12-05T11:40:00Z",
      rejected: true,
      source: "refusal",
    });

    // A new heart: a new tracker on the same database.
    const after = new UsageTracker(db, new Hub(), () => {}, now);
    // The reading is kept; its reset time passed, so its use reads as unknown since then.
    expect(after.get(runtime).session).toMatchObject({
      usedPct: null,
      resetsAt: "2026-12-05T11:40:00Z",
      readAt: NOW.toISOString(),
      unknownSince: "2026-12-05T11:40:00.000Z",
    });
    const economy = new Economy({ db, settings, usage: after, notify: () => {}, now });
    economy.setEat("app", "paused", "usage");
    economy.assess(["app"], 0);
    expect(economy.eatState("app").state).toBe("eating");
  });
});

/** A tracker and an economy on a clock the test moves, with the notifications they sent. */
function clocked(start = NOW) {
  const home = tempDir("economy");
  const db = new Db(":memory:");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  // Eats alone: self-consumption, on by default, would make every project hungry.
  settings.update({ selfConsumption: { mode: "off" } });
  let at = start.getTime();
  const now = () => new Date(at);
  const sent: string[] = [];
  const usage = new UsageTracker(db, new Hub(), (e) => sent.push(e), now);
  const economy = new Economy({ db, settings, usage, notify: (e) => sent.push(e), now });
  const runtime = economy.runtime();
  const read = (resetsAt: string, utilization: number | null, rejected = false) =>
    usage.onRateLimit(runtime, {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization,
      resetsAt,
      rejected,
      source: "rate_limit_event",
    });
  const advance = (minutes: number) => {
    at += minutes * 60_000;
  };
  return { usage, economy, runtime, sent, read, advance, settings };
}

describe("a provider reading from a later window (an early reset)", () => {
  it("fires usage.reset once and tells the listeners, even without a percentage", () => {
    const t = clocked();
    const heard: string[] = [];
    t.usage.onReset((runtime, window) => heard.push(`${runtime}/${window}`));
    t.read("2026-12-05T17:00:00Z", 1, true);
    t.read("2026-12-05T18:30:00Z", null);
    t.read("2026-12-05T18:30:00Z", null);
    expect(heard).toEqual([`${t.runtime}/session`]);
    expect(t.sent.filter((e) => e === "usage.reset")).toHaveLength(1);
  });

  it("is not a reset when the reset time only drifts by seconds, or the reading was refused", () => {
    const t = clocked();
    const heard: string[] = [];
    t.usage.onReset((runtime) => heard.push(runtime));
    t.read("2026-12-05T17:00:00Z", 1, true);
    t.read("2026-12-05T17:00:30Z", 1, true);
    t.read("2026-12-05T22:00:00Z", 1, true);
    expect(heard).toEqual([]);
  });

  it("resumes an eat paused for quota, which the reading without a percentage does not pause again", () => {
    const t = clocked();
    t.read("2026-12-05T17:00:00Z", 1, true);
    t.economy.setEat("app", "paused", "usage");
    t.usage.onReset((runtime, window) => t.economy.resumeAll(["app"], runtime, window, "reset"));
    t.read("2026-12-05T18:30:00Z", null);
    expect(t.economy.eatState("app").state).toBe("eating");
    t.economy.assess(["app"], 0);
    expect(t.economy.eatState("app").state).toBe("eating");
  });

  it("never resumes an eat the user paused", () => {
    const t = clocked();
    t.economy.setEat("app", "paused", "bask");
    expect(t.economy.resumeAll(["app"], t.runtime, "session", "reset")).toEqual([]);
    expect(t.economy.eatState("app").state).toBe("paused");
  });
});

describe("an eat paused for quota tries one card every quotaRetryMinutes", () => {
  function paused(used: number, retryMinutes = 15) {
    const t = clocked();
    t.settings.update({ feast: { quotaRetryMinutes: retryMinutes } });
    t.read("2026-12-05T17:00:00Z", used, used >= 1);
    t.economy.setEat("app", "paused", "usage");
    t.economy.assess(["app"], 0);
    return t;
  }

  it("may start one card once the interval passed, then waits for the next interval", () => {
    const t = paused(1);
    expect(t.economy.hungry("app")).toBe(false);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(true);
    t.economy.probed("app");
    expect(t.economy.hungry("app")).toBe(false);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    expect(t.economy.eatState("app").state).toBe("paused");
  });

  it("probes within quotaRetryMinutes when the refusal named no reset time", () => {
    const t = clocked();
    t.settings.update({ feast: { quotaRetryMinutes: 15 } });
    t.usage.onRateLimit(t.runtime, {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 1,
      resetsAt: null,
      rejected: true,
      source: "refusal",
    });
    t.economy.setEat("app", "paused", "usage");
    t.economy.assess(["app"], 0);
    t.advance(14);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    t.advance(1);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(true);
  });

  it("follows the configured interval", () => {
    const t = paused(1, 30);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(true);
  });

  it("does not try while one of its cards runs: that card tries again by itself", () => {
    const t = paused(1);
    t.advance(15);
    t.economy.assess(["app"], 0, () => true);
    expect(t.economy.hungry("app")).toBe(false);
  });

  it("resumes instead of trying below 100%: the eat uses the whole window", () => {
    const t = paused(0.95);
    expect(t.economy.eatState("app").state).toBe("eating");
  });
});

describe("forgetting a reading the provider contradicted", () => {
  it("drops a window's percentage taken before the given time, and keeps a fresher one", () => {
    const t = clocked();
    t.read("2026-12-05T17:00:00Z", 1, true);
    const pause = new Date(NOW.getTime() + 1);
    t.advance(1);
    expect(t.usage.forget(t.runtime, "session", pause)).toBe(true);
    expect(t.usage.get(t.runtime).session).toMatchObject({ usedPct: null, resetsAt: "2026-12-05T17:00:00Z" });
    t.read("2026-12-05T17:00:00Z", 0.4);
    expect(t.usage.forget(t.runtime, "session", pause)).toBe(false);
    expect(t.usage.get(t.runtime).session.usedPct).toBe(40);
  });
});

describe("windows whose reading expired", () => {
  it("resumes an eat paused for quota once the reading is older than the window, before its reset time", () => {
    const t = clocked();
    // A reset time far ahead (as a rolling window may give) but a reading of a 300-minute window.
    t.read("2026-12-06T13:30:00Z", 1, true);
    t.economy.setEat("app", "paused", "usage");
    t.advance(299);
    t.economy.assess(["app"], 0);
    expect(t.economy.eatState("app").state).toBe("paused");
    t.advance(1);
    t.economy.assess(["app"], 0);
    expect(t.economy.eatState("app").state).toBe("eating");
  });
});

describe("eats use the whole window", () => {
  it("keeps eating at a usage above the old stop threshold, and pauses only at 100%", () => {
    const t = clocked();
    t.settings.update({ feast: { stopAtUsage: 0.5 } });
    t.economy.setEat("app", "eating", null);
    t.read("2026-12-05T17:00:00Z", 0.95);
    t.economy.assess(["app"], 0);
    expect(t.economy.eatState("app").state).toBe("eating");
    t.read("2026-12-05T17:00:00Z", 1);
    t.economy.assess(["app"], 0);
    expect(t.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
  });
});

describe("self-consumption", () => {
  const low = Card.parse({
    ...newCard("APP-1"),
    project: "app",
    risk: "low",
    status: "ready",
    createdAt: "2026-12-05T00:00:00Z",
  });
  const high = Card.parse({
    ...newCard("APP-2"),
    project: "app",
    risk: "high",
    status: "ready",
    createdAt: "2026-12-05T00:00:00Z",
  });

  /** A clocked economy with self-consumption on, taking only low-risk cards. */
  function selfConsuming() {
    const t = clocked();
    t.settings.update({ selfConsumption: { mode: "on", eligibleRisks: ["low"] } });
    return t;
  }

  const takes = (t: ReturnType<typeof clocked>) => t.economy.hungry("app") && t.economy.eligible("app")(low);

  it("takes eligible-risk cards while session and weekly usage are unknown", () => {
    const t = selfConsuming();
    t.economy.assess(["app"], 0);
    expect(takes(t)).toBe(true);
    expect(t.economy.eligible("app")(high)).toBe(false);
  });

  it("takes eligible-risk cards while session and weekly usage are known and low", () => {
    const t = selfConsuming();
    t.read("2026-12-05T17:00:00Z", 0.1);
    t.usage.onRateLimit(t.runtime, weekly(0.1, "2026-12-09T00:00:00Z"));
    t.economy.assess(["app"], 0);
    expect(takes(t)).toBe(true);
  });

  it("takes eligible-risk cards while session and weekly usage are high: no reserve holds them back", () => {
    const t = selfConsuming();
    t.settings.update({ feast: { stopAtUsage: 0.5 } });
    t.read("2026-12-05T17:00:00Z", 0.97);
    t.usage.onRateLimit(t.runtime, weekly(0.99, "2026-12-09T00:00:00Z"));
    t.economy.assess(["app"], 0);
    expect(takes(t)).toBe(true);
  });

  it("takes eligible-risk cards while session and weekly readings are stale", () => {
    const t = selfConsuming();
    t.usage.onRateLimit(t.runtime, weekly(0.95, "2026-12-05T14:00:00Z"));
    t.read("2026-12-05T14:00:00Z", 0.95);
    t.advance(60);
    expect(t.usage.get(t.runtime).weekly.unknownSince).not.toBeNull();
    expect(t.usage.get(t.runtime).session.unknownSince).not.toBeNull();
    t.economy.assess(["app"], 0);
    expect(takes(t)).toBe(true);
  });

  it("takes nothing in a project the user basked", () => {
    const t = selfConsuming();
    t.economy.setEat("app", "paused", "bask");
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    expect(t.economy.selfConsumed("app")).toBe(false);
  });

  it("lets an eating project start every Ready card whatever its risk, and not as self-consumption", () => {
    const t = selfConsuming();
    t.economy.setEat("app", "eating", null);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(true);
    expect(t.economy.eligible("app")(high)).toBe(true);
    expect(t.economy.selfConsumed("app")).toBe(false);
  });

  const longTerm = Card.parse({
    ...newCard("APP-3"),
    project: "app",
    risk: "low",
    status: "backlog",
    backlog: "long-term",
    writeScope: [],
    acceptance: [],
    createdAt: "2026-12-05T00:00:00Z",
  });

  it("never takes a long-term backlog card under self-consumption", () => {
    const t = selfConsuming();
    t.economy.assess(["app"], 0);
    expect(takes(t)).toBe(true);
    expect(t.economy.eligible("app")(longTerm)).toBe(false);
  });

  it("never lets an eat start a long-term backlog card", () => {
    const t = selfConsuming();
    t.economy.setEat("app", "eating", null);
    t.economy.assess(["app"], 0);
    expect(t.economy.eligible("app")(high)).toBe(true);
    expect(t.economy.eligible("app")(longTerm)).toBe(false);
  });

  it("counts a project that neither eats nor was basked as self-consumed", () => {
    const t = selfConsuming();
    t.economy.assess(["app"], 0);
    expect(t.economy.selfConsumed("app")).toBe(true);
  });

  it("takes nothing by itself when off", () => {
    const t = clocked();
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
  });

  it("notifies only when it starts or stops dispatching", () => {
    const t = clocked();
    t.economy.assess(["app"], 0);
    t.economy.assess(["app"], 0);
    t.settings.update({ selfConsumption: { mode: "on" } });
    t.economy.assess(["app"], 0);
    t.read("2026-12-05T17:00:00Z", 0.99);
    t.economy.assess(["app"], 0);
    t.settings.update({ selfConsumption: { mode: "off" } });
    t.economy.assess(["app"], 0);
    t.economy.assess(["app"], 0);
    expect(t.sent.filter((e) => e.startsWith("feasting."))).toEqual([
      "feasting.started",
      "feasting.finished",
    ]);
  });

  it("shows its mode on the Feast view, and why nothing starts", () => {
    const t = clocked();
    const agents: { running: number; allowed: number; limitedBy: string | null } = {
      running: 0,
      allowed: 4,
      limitedBy: null,
    };
    const plan = t.economy.assess(["app"], 0);
    const view = (startable: boolean, a = agents) =>
      t.economy.view(
        t.economy.states(["app"], () => startable),
        () => [],
        a,
        plan,
      ).selfConsumption;
    expect(view(true)).toEqual({
      mode: "off",
      reason: "self-consumption is off: cards start only through eat and bite",
    });
    t.settings.update({ selfConsumption: { mode: "on", eligibleRisks: ["low", "medium"] } });
    expect(view(true)).toEqual({ mode: "on", reason: null });
    expect(view(false)).toEqual({ mode: "on", reason: "no ready card of an eligible risk (low, medium)" });
    expect(view(false, { running: 1, allowed: 4, limitedBy: null }).reason).toBeNull();
    expect(view(true, { running: 0, allowed: 0, limitedBy: "memory" }).reason).toBe(
      "no agent slot free: memory",
    );
  });
});

/** A weekly reading of the session runtime. */
function weekly(utilization: number, resetsAt: string) {
  return {
    type: "rate_limit" as const,
    window: "weekly" as const,
    windowMinutes: 10080,
    utilization,
    resetsAt,
    rejected: false,
    source: "rate_limit_event" as const,
  };
}

/** A tracker on a moving clock that records each notification and how much boros consumed (HEART-35). */
function announcing(db = new Db(":memory:"), start = NOW) {
  let at = start.getTime();
  const now = () => new Date(at);
  const notes: Array<{ event: string; title: string; body: string }> = [];
  const heard: string[] = [];
  const tracker = (random: () => number = Math.random) => {
    const usage = new UsageTracker(
      db,
      new Hub(),
      (event, title, body) => notes.push({ event, title, body }),
      now,
      () => "",
      random,
    );
    usage.onReset((runtime, window) => heard.push(`${runtime}/${window}`));
    return usage;
  };
  const usage = tracker();
  const ledger = new UsageLedger({ db, problem: () => {}, now });
  ledger.record(
    {
      sessionId: "s",
      runtime: "claude",
      requestModel: "opus",
      requestEffort: null,
      project: "app",
      cardId: "APP-1",
      phase: "implement",
      role: "fang",
    },
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      reasoningOutputTokens: null,
      webSearchRequests: 0,
      provider: "anthropic",
      responseModel: "claude-opus-5-5",
      latencyMs: 1,
    },
  );
  const read = (
    u: UsageTracker,
    window: "session" | "weekly",
    resetsAt: string,
    utilization: number | null,
    rejected = false,
  ) =>
    u.onRateLimit("claude", {
      type: "rate_limit",
      window,
      windowMinutes: window === "weekly" ? 10080 : 300,
      utilization,
      resetsAt,
      rejected,
      source: "rate_limit_event",
    });
  const resets = () => notes.filter((n) => n.event === "usage.reset");
  const calls = () => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM llm_calls")?.n ?? 0;
  const storedUsed = () =>
    db.get<{ used: number | null }>("SELECT session_used AS used FROM usage ORDER BY rowid DESC LIMIT 1")
      ?.used;
  return {
    db,
    usage,
    tracker,
    read,
    resets,
    heard,
    calls,
    storedUsed,
    advance: (minutes: number) => {
      at += minutes * 60_000;
    },
  };
}

describe("usage.reset at a stored reset time (HEART-35)", () => {
  it("sends one usage.reset with a session phrase on the first tick after the reset, wakes the listeners and clears the stale use, with no model call", () => {
    const t = announcing();
    t.read(t.usage, "session", "2026-12-05T14:30:00Z", 1, true);
    t.advance(59);
    t.usage.checkResets();
    expect(t.resets()).toHaveLength(0);
    t.advance(2);
    t.usage.checkResets();
    t.usage.checkResets();
    expect(t.resets()).toHaveLength(1);
    expect(SESSION_PHRASES).toContain(t.resets()[0]?.title);
    expect(t.resets()[0]?.body).toBe("Claude's 5-hour window reset.");
    expect(t.heard).toEqual(["claude/session"]);
    expect(t.storedUsed()).toBeNull();
    expect(t.calls()).toBe(1);
  });

  it("titles a weekly reset with a weekly phrase", () => {
    const t = announcing();
    t.read(t.usage, "weekly", "2026-12-05T14:30:00Z", 1, true);
    t.advance(61);
    t.usage.checkResets();
    expect(t.resets()).toHaveLength(1);
    expect(WEEKLY_PHRASES).toContain(t.resets()[0]?.title);
    expect(t.resets()[0]?.body).toBe("Claude's weekly window reset.");
  });

  it("sends exactly one usage.reset when the reset passed while the heart was stopped", () => {
    const t = announcing();
    t.read(t.usage, "session", "2026-12-05T14:30:00Z", 1, true);
    // The heart stops before the reset and starts after it: a new tracker on the same database.
    t.advance(90);
    const started = t.tracker();
    started.checkResets();
    expect(t.resets()).toHaveLength(1);
    t.tracker().checkResets();
    expect(t.resets()).toHaveLength(1);
  });

  it("sends nothing more for a reading that confirms a reset the tick already announced", () => {
    const t = announcing();
    t.read(t.usage, "session", "2026-12-05T14:30:00Z", 1, true);
    t.advance(61);
    t.usage.checkResets();
    t.read(t.usage, "session", "2026-12-05T19:30:00Z", 0.01);
    t.usage.checkResets();
    expect(t.resets()).toHaveLength(1);
    expect(t.heard).toEqual(["claude/session"]);
  });

  it("announces once from a reading that confirms the reset before the tick does", () => {
    const t = announcing();
    t.read(t.usage, "session", "2026-12-05T14:30:00Z", 1, true);
    t.advance(30);
    // The provider reset the window early: a reading of the next window.
    t.read(t.usage, "session", "2026-12-05T19:00:00Z", 0.01);
    t.advance(31);
    t.usage.checkResets();
    expect(t.resets()).toHaveLength(1);
    expect(t.resets()[0]?.body).toBe("Claude's 5-hour window reset.");
    expect(t.heard).toEqual(["claude/session"]);
  });
});

describe("an eat-locked project (FIX-232)", () => {
  function locked() {
    const t = clocked();
    t.settings.update({ feast: { eatLocked: ["app"] } });
    return t;
  }

  it("never turns its eat on, and leaves the other projects' eats alone", () => {
    const t = locked();
    t.economy.setEat("app", "eating", null);
    t.economy.setEat("web", "eating", null);
    expect(t.economy.eatState("app").state).toBe("idle");
    expect(t.economy.eatState("web").state).toBe("eating");
    // Turning it off still works.
    t.economy.setEat("app", "paused", "bask");
    expect(t.economy.eatState("app")).toEqual({ state: "paused", reason: "bask" });
  });

  it("is not resumed by the quota auto-resume once its window resets", () => {
    const t = clocked();
    t.read("2026-12-05T14:00:00Z", 1, true);
    t.economy.setEat("app", "paused", "usage");
    t.settings.update({ feast: { eatLocked: ["app"] } });
    t.advance(60);
    t.economy.assess(["app"], 0);
    expect(t.economy.resume("app", "the quota is back")).toBe(false);
    expect(t.economy.resumeAll(["app"], t.runtime, "session", "the window reset")).toEqual([]);
    expect(t.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
    expect(t.sent).not.toContain("eat.resumed");
  });

  it("takes no agent slot from Feast, a quota try or self-consumption", () => {
    const t = locked();
    t.read("2026-12-05T17:00:00Z", 1, true);
    t.economy.setEat("app", "paused", "usage");
    t.economy.assess(["app"], 0);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    t.settings.update({ selfConsumption: { mode: "on" } });
    expect(t.economy.hungry("app")).toBe(false);
    expect(t.economy.hungry("web")).toBe(true);
    expect(
      t.economy.eligible("app")(
        Card.parse({
          ...newCard("APP-1"),
          project: "app",
          risk: "low",
          status: "ready",
          createdAt: "2026-12-05T00:00:00Z",
        }),
      ),
    ).toBe(false);
  });

  it("ends an eat left on when the lock was set once nothing of it runs", () => {
    const t = clocked();
    t.economy.setEat("app", "eating", null);
    t.settings.update({ feast: { eatLocked: ["app"] } });
    const states = t.economy.states(["app"], () => true);
    expect(states[0]?.hasStartable).toBe(false);
    t.economy.finish(["app"], () => false, states);
    expect(t.economy.eatState("app").state).toBe("idle");
  });
});

describe("an eat whose Ready cards are held only until a known time (boros#1424)", () => {
  it("does not finish: it waits for the earliest expiry", () => {
    const economy = setup("2026-12-05T15:00:00Z");
    economy.setEat("app", "eating", null);
    const states = economy.states(["app"], () => false);
    const until = heldOnlyUntil(["2026-12-05T14:00:00Z", "2026-12-05T13:45:00Z"]);
    expect(until).toBe("2026-12-05T13:45:00Z");
    economy.finish(
      ["app"],
      () => false,
      states,
      () => until,
    );
    expect(economy.eatState("app").state).toBe("eating");
  });

  it("finishes when one Ready card is held without a known expiry", () => {
    const economy = setup("2026-12-05T15:00:00Z");
    economy.setEat("app", "eating", null);
    const states = economy.states(["app"], () => false);
    const until = heldOnlyUntil(["2026-12-05T14:00:00Z", null]);
    expect(until).toBeNull();
    economy.finish(
      ["app"],
      () => false,
      states,
      () => until,
    );
    expect(economy.eatState("app").state).toBe("idle");
  });
});
