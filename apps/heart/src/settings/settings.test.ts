import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { resolveRole } from "./roles";
import { SettingsStore } from "./store";

const brain = join(import.meta.dirname, "../../../../brain");

function store() {
  const dir = tempDir("settings");
  return {
    dir,
    s: new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
      now: () => new Date("2026-12-03T12:00:00Z"),
    }),
  };
}

describe("notification levels", () => {
  it("migrates the old priorities of a user's settings to levels", () => {
    const dir = tempDir("settings");
    writeFileSync(
      join(dir, "settings.yaml"),
      [
        "notifications:",
        "  push:",
        "    sleep: [high, medium]",
        "  summaryOnSleepEnd: false",
        "  events:",
        "    card.started: high",
        "    card.finished: medium",
        "    card.blocked: low",
        "",
      ].join("\n"),
    );
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    const events = s.get().notifications.events;
    expect(events["card.started"]).toBe("time_sensitive");
    expect(events["card.finished"]).toBe("active");
    expect(events["card.blocked"]).toBe("passive");
  });

  it("makes only the urgent events time sensitive by default", () => {
    const { s } = store();
    const events = s.get().notifications.events;
    const by = (level: string) =>
      Object.entries(events)
        .filter(([, l]) => l === level)
        .map(([e]) => e)
        .sort();
    expect(by("time_sensitive")).toEqual(
      [
        "card.high_risk_approval",
        "card.one_way_door",
        "heart.problem",
        // A disk under scheduler.minFreeDiskGb pushes at any hour (HEART-42, ADR 0029).
        "disk.low",
        "main.red",
      ].sort(),
    );
    expect(events["card.blocked"]).toBe("active");
    expect(events["usage.90"]).toBe("active");
    for (const e of [
      "card.finished",
      "card.started",
      "card.pr_opened",
      "eat.started",
      "eat.paused",
      "eat.resumed",
      "eat.finished",
      "feasting.started",
      "feasting.finished",
    ] as const)
      expect(events[e]).toBe("passive");
  });
});

describe("SettingsStore", () => {
  it("loads the brain defaults", () => {
    const { s } = store();
    expect(s.get().scheduler.maxAgents).toBe(6);
    expect(s.get().alwaysFeasting.weeklyReserve).toBe(0.2);
  });

  it("provides a cache dir per package manager with the variables that point at it", () => {
    const { s } = store();
    const { cacheDirs } = s.get().sandbox;
    expect(Object.keys(cacheDirs).sort()).toEqual(["npm", "pnpm", "yarn"]);
    expect(cacheDirs.pnpm?.env).toContain("npm_config_store_dir");
    expect(cacheDirs.npm?.env).toContain("npm_config_cache");
    expect(cacheDirs.yarn?.env).toContain("YARN_CACHE_FOLDER");
  });

  it("rejects cache dirs that could leave the project's folder or break the environment", () => {
    const { s } = store();
    const add = (name: string, env: string[]) => () =>
      s.update({ sandbox: { cacheDirs: { [name]: { env } } } });
    expect(add("../other", ["X"])).toThrow();
    expect(add("..", ["X"])).toThrow();
    expect(add("pip", [])).toThrow();
    expect(add("pip", ["NOT A NAME"])).toThrow();
    const locks = (l: string[]) => () =>
      s.update({ sandbox: { cacheDirs: { pip: { env: ["PIP_CACHE_DIR"], locks: l } } } });
    expect(locks(["/etc/pip-locks"])).toThrow();
    expect(locks(["/tmp/../etc"])).toThrow();
    expect(locks(["/tmp/a/b"])).toThrow();
    expect(s.get().sandbox.cacheDirs.pnpm?.locks).toEqual([
      "/tmp/pnpm-store-operation-locks-{uid}",
      "/tmp/pnpm-dir-locks-{uid}",
    ]);
    add("pip", ["PIP_CACHE_DIR"])();
    expect(s.get().sandbox.cacheDirs.pip?.env).toEqual(["PIP_CACHE_DIR"]);
  });

  it("persists only the difference from the defaults and logs each change", () => {
    const { s, dir } = store();
    s.update({ alwaysFeasting: { weeklyReserve: 0.15 } });
    expect(s.overrides()).toEqual({ "alwaysFeasting.weeklyReserve": 0.15 });
    expect(readFileSync(join(dir, "settings.yaml"), "utf8")).toContain("weeklyReserve: 0.15");
    const log = readFileSync(join(dir, "changelog.jsonl"), "utf8").trim().split("\n");
    expect(JSON.parse(log[0] ?? "{}")).toMatchObject({
      path: "alwaysFeasting.weeklyReserve",
      from: 0.2,
      to: 0.15,
    });
  });

  it("resets a value to its default", () => {
    const { s } = store();
    s.update({ scheduler: { maxAgents: 3 } });
    s.reset("scheduler.maxAgents");
    expect(s.get().scheduler.maxAgents).toBe(6);
    expect(s.overrides()).toEqual({});
  });

  it("rejects invalid values without writing", () => {
    const { s } = store();
    expect(() => s.update({ feast: { stopAtUsage: 1.5 } })).toThrow();
    expect(s.get().feast.stopAtUsage).toBe(0.9);
  });

  it("rejects a role left without an enabled runtime", () => {
    const { s } = store();
    expect(() => s.update({ runtimes: { claude: { enabled: false } } })).toThrow(/no assignment/);
  });

  it("requires feast shares to sum to 100", () => {
    const { s } = store();
    expect(() => s.update({ feast: { shares: { a: 60, b: 30 } } })).toThrow(/sum to 100/);
    s.update({ feast: { shares: { a: 60, b: 40 } } });
  });
});

describe("resolveRole", () => {
  it("falls back to Claude for high-risk review while Codex is disabled", () => {
    const { s } = store();
    expect(resolveRole(s.get(), "chew", "high").runtime).toBe("claude");
  });

  it("uses Codex for high-risk review once enabled", () => {
    const { s } = store();
    s.update({ runtimes: { codex: { enabled: true } } });
    expect(resolveRole(s.get(), "chew", "high").runtime).toBe("codex");
    expect(resolveRole(s.get(), "chew", "low").runtime).toBe("claude");
  });

  it("runs the judge on the runtime's strongest model by default", () => {
    const { s } = store();
    expect(resolveRole(s.get(), "judge", null)).toEqual({
      runtime: "claude",
      tier: "reasoning",
      model: "opus",
      effort: null,
    });
  });

  it("keeps a user's old tier-only assignments working unchanged", () => {
    const dir = tempDir("settings");
    writeFileSync(
      join(dir, "settings.yaml"),
      [
        "roles:",
        "  judge: [{ runtime: claude, tier: standard }]",
        "  fang:",
        "    - { runtime: claude, tier: reasoning, risks: [high] }",
        "    - { runtime: claude, tier: fast }",
        "",
      ].join("\n"),
    );
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    expect(resolveRole(s.get(), "judge", null)).toEqual({
      runtime: "claude",
      tier: "standard",
      model: "sonnet",
      effort: null,
    });
    expect(resolveRole(s.get(), "fang", "high").model).toBe("opus");
    expect(resolveRole(s.get(), "fang", "low").model).toBe("haiku");
  });

  it("uses the model and effort chosen for an action instead of the tier's", () => {
    const { s } = store();
    s.update({
      roles: {
        judge: [{ runtime: "claude", tier: "reasoning", model: "fable", effort: "high" }],
        chew: [
          { runtime: "claude", tier: "reasoning", model: "fable", risks: ["high"] },
          { runtime: "claude", tier: "reasoning" },
        ],
      },
    });
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({ model: "fable", effort: "high" });
    expect(resolveRole(s.get(), "chew", "high")).toMatchObject({ model: "fable", effort: null });
    expect(resolveRole(s.get(), "chew", "low")).toMatchObject({ model: "opus", effort: null });
  });

  it("drops the effort of a runtime that takes none", () => {
    const { s } = store();
    s.update({
      runtimes: { codex: { enabled: true } },
      roles: { judge: [{ runtime: "codex", tier: "reasoning", effort: "max" }] },
    });
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({ runtime: "codex", effort: null });
  });

  it("rejects an effort level the runtimes do not know", () => {
    const { s } = store();
    expect(() =>
      s.update({ roles: { judge: [{ runtime: "claude", tier: "reasoning", effort: "extreme" }] } }),
    ).toThrow();
  });

  it("runs the judge on the model set for it", () => {
    const { s } = store();
    s.update({ roles: { judge: [{ runtime: "claude", tier: "standard" }] } });
    expect(resolveRole(s.get(), "judge", null).model).toBe("sonnet");
  });

  it("never gives execution to a runtime that failed isolation", () => {
    const { s } = store();
    s.update({ runtimes: { codex: { enabled: true } } });
    expect(resolveRole(s.get(), "handoff", null, (r) => r !== "codex").runtime).toBe("claude");
  });
});
