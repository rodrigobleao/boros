import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { Economy } from "./economy";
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
  const now = () => NOW;
  const usage = new UsageTracker(
    db,
    new Hub(),
    () => {},
    () => 0,
    now,
  );
  const economy = new Economy({ db, settings, usage, notify: () => {}, now });
  // The last reading of the session window, taken when it was used up.
  usage.onRateLimit(economy.runtime(), {
    type: "rate_limit",
    window: "session",
    windowMinutes: 300,
    utilizationPct: 100,
    resetsAt,
    rejected: true,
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
    const before = new UsageTracker(
      db,
      new Hub(),
      () => {},
      () => 0,
      now,
    );
    const runtime = new Economy({ db, settings, usage: before, notify: () => {}, now }).runtime();
    before.onRateLimit(runtime, {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilizationPct: 100,
      resetsAt: "2026-12-05T11:40:00Z",
      rejected: true,
    });

    // A new heart: a new tracker on the same database.
    const after = new UsageTracker(
      db,
      new Hub(),
      () => {},
      () => 0,
      now,
    );
    expect(after.get(runtime).session).toMatchObject({ usedPct: 100, resetsAt: "2026-12-05T11:40:00Z" });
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
  let at = start.getTime();
  const now = () => new Date(at);
  const sent: string[] = [];
  const usage = new UsageTracker(
    db,
    new Hub(),
    (e) => sent.push(e),
    () => 0,
    now,
  );
  const economy = new Economy({ db, settings, usage, notify: (e) => sent.push(e), now });
  const runtime = economy.runtime();
  const read = (resetsAt: string, utilizationPct: number | null, rejected = false) =>
    usage.onRateLimit(runtime, {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilizationPct,
      resetsAt,
      rejected,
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
    t.read("2026-12-05T17:00:00Z", 100, true);
    t.read("2026-12-05T18:30:00Z", null);
    t.read("2026-12-05T18:30:00Z", null);
    expect(heard).toEqual([`${t.runtime}/session`]);
    expect(t.sent.filter((e) => e === "usage.reset")).toHaveLength(1);
  });

  it("is not a reset when the reset time only drifts by seconds, or the reading was refused", () => {
    const t = clocked();
    const heard: string[] = [];
    t.usage.onReset((runtime) => heard.push(runtime));
    t.read("2026-12-05T17:00:00Z", 100, true);
    t.read("2026-12-05T17:00:30Z", 100, true);
    t.read("2026-12-05T22:00:00Z", 100, true);
    expect(heard).toEqual([]);
  });

  it("resumes an eat paused for quota, which the reading without a percentage does not pause again", () => {
    const t = clocked();
    t.read("2026-12-05T17:00:00Z", 100, true);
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
  function paused(pct: number, retryMinutes = 15) {
    const t = clocked();
    t.settings.update({ feast: { quotaRetryMinutes: retryMinutes } });
    t.read("2026-12-05T17:00:00Z", pct, pct >= 100);
    t.economy.setEat("app", "paused", "usage");
    t.economy.assess(["app"], 0);
    return t;
  }

  it("may start one card once the interval passed, then waits for the next interval", () => {
    const t = paused(100);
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

  it("follows the configured interval", () => {
    const t = paused(100, 30);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(true);
  });

  it("does not try while one of its cards runs: that card tries again by itself", () => {
    const t = paused(100);
    t.advance(15);
    t.economy.assess(["app"], 0, () => true);
    expect(t.economy.hungry("app")).toBe(false);
  });

  it("does not spend the reserve the user kept below 100%", () => {
    const t = paused(95);
    t.advance(15);
    t.economy.assess(["app"], 0);
    expect(t.economy.hungry("app")).toBe(false);
  });
});

describe("forgetting a reading the provider contradicted", () => {
  it("drops a window's percentage taken before the given time, and keeps a fresher one", () => {
    const t = clocked();
    t.read("2026-12-05T17:00:00Z", 100, true);
    const pause = new Date(NOW.getTime() + 1);
    t.advance(1);
    expect(t.usage.forget(t.runtime, "session", pause)).toBe(true);
    expect(t.usage.get(t.runtime).session).toMatchObject({ usedPct: null, resetsAt: "2026-12-05T17:00:00Z" });
    t.read("2026-12-05T17:00:00Z", 40);
    expect(t.usage.forget(t.runtime, "session", pause)).toBe(false);
    expect(t.usage.get(t.runtime).session.usedPct).toBe(40);
  });
});
