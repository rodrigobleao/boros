import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SettingsStore } from "../settings/store";
import { Economy } from "./economy";
import { UsageTracker } from "./usage";

const brain = join(import.meta.dirname, "../../../../brain");
const NOW = new Date("2026-12-05T13:30:00Z");

function setup(resetsAt: string) {
  const home = mkdtempSync(join(tmpdir(), "boros-economy-"));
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
    const home = mkdtempSync(join(tmpdir(), "boros-economy-"));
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
