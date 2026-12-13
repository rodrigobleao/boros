import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { migrateSelfConsumption } from "./migrate";
import { SettingsStore } from "./store";

const brain = join(import.meta.dirname, "../../../../brain");

/** A store over the brain defaults whose user settings file holds `userYaml` (none when undefined). */
function store(userYaml?: string) {
  const dir = tempDir("self-consumption");
  if (userYaml !== undefined) writeFileSync(join(dir, "settings.yaml"), userYaml);
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
    now: () => new Date("2026-12-13T12:00:00Z"),
  });
}

describe("selfConsumption setting", () => {
  it("defaults to mode on with every risk eligible", () => {
    expect(store().get().selfConsumption).toEqual({ mode: "on", eligibleRisks: ["low", "medium", "high"] });
  });

  it("fills the section from its defaults when a settings object has none", () => {
    const whole = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8")) as Record<string, unknown>;
    const { selfConsumption: _gone, ...older } = whole;
    expect(SettingsSchema.parse(older).selfConsumption).toEqual({
      mode: "on",
      eligibleRisks: ["low", "medium", "high"],
    });
  });

  it("refuses a mode other than off or on", () => {
    expect(() => store().update({ selfConsumption: { mode: "sometimes" } })).toThrow();
  });
});

describe("legacy alwaysFeasting loading", () => {
  it("loads alwaysFeasting.enabled true as mode on", () => {
    // mode on is also the default, so the mapping is checked on its own and through the store.
    expect(migrateSelfConsumption({ alwaysFeasting: { enabled: true } })).toEqual({
      alwaysFeasting: { enabled: true },
      selfConsumption: { mode: "on" },
    });
    expect(store("alwaysFeasting:\n  enabled: true\n").get().selfConsumption.mode).toBe("on");
  });

  it("loads alwaysFeasting.enabled false as mode off", () => {
    expect(store("alwaysFeasting:\n  enabled: false\n").get().selfConsumption.mode).toBe("off");
  });

  it("keeps a mode already set under selfConsumption over alwaysFeasting.enabled", () => {
    const yaml = 'alwaysFeasting:\n  enabled: false\nselfConsumption:\n  mode: "on"\n';
    expect(store(yaml).get().selfConsumption.mode).toBe("on");
  });
});

describe("retired feast keys", () => {
  it("ignores feast.today, boost, boostUntil, interactiveReserve and weeklyReserve without error", () => {
    const yaml = [
      "feast:",
      "  today: true",
      "  boost: 0.5",
      "  boostUntil: 2026-12-01T00:00:00Z",
      "  interactiveReserve: 0.1",
      "  weeklyReserve: 0.3",
      "  autoResume: false",
      "",
    ].join("\n");
    const s = store(yaml).get();
    expect(s.feast.autoResume).toBe(false);
    for (const key of ["today", "boost", "boostUntil", "interactiveReserve", "weeklyReserve"])
      expect(s.feast).not.toHaveProperty(key);
  });

  it("loads an existing feast.stopAtUsage key without error", () => {
    expect(() => store("feast:\n  stopAtUsage: 0.8\n").get()).not.toThrow();
  });
});
