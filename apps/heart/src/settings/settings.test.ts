import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type LegacyAiEntry,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  type RoleAssignment,
  type RuntimeId,
  type Settings,
  SettingsSchema,
} from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { resolveRole } from "../routing/resolve";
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

  it("ships the wave promotion threshold, at 3 open cards (HEART-148)", () => {
    const { s } = store();
    expect(s.get().scheduler.wavePromoteAt).toBe(3);
  });

  it("ships the circuit breaker thresholds, a level for breaker.opened and the safety module as protected (HEART-36)", () => {
    const { s } = store();
    expect(s.get().safety.breakers).toEqual({
      codeFailureCards: 3,
      sameFailureCards: 2,
      windowMinutes: 60,
      coolDownMinutes: 30,
      maxCoolDownMinutes: 240,
      scopedHold: true,
      diagnosisRetryMinutes: 10,
    });
    expect(s.get().notifications.events["breaker.opened"]).toBe("active");
    expect(s.get().scope.projects.boros).toContain("apps/heart/src/safety/**");
  });

  it("ships a daily card cap of 5 for grooming (HEART-33)", () => {
    const raw = (file: string) => YAML.parse(readFileSync(join(brain, file), "utf8"));
    expect(raw("defaults.yaml").loops).toEqual({ dailyCardCap: 5 });
    expect(raw("defaults.d/loops.yaml")).toEqual({ dailyCardCap: 5 });
    const { s } = store();
    expect(s.get().loops.dailyCardCap).toBe(5);
  });

  it("parses a settings file without a loops section with a daily card cap of 5 (HEART-33)", () => {
    const defaults = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8"));
    delete defaults.loops;
    expect(SettingsSchema.parse(defaults).loops.dailyCardCap).toBe(5);
  });

  it("loads a settings file from before the irreversible-step gate, keeping the shipped approval defaults (boros#1667)", () => {
    // The gate (scheduler/risk.ts irreversibleKind) reads the card and its diff, no setting: an older file that
    // sets only some quality fields, and no approvalRisks, still loads with the defaults filled in.
    const dir = tempDir("settings");
    writeFileSync(join(dir, "settings.yaml"), ["quality:", "  maxReviewRounds: 3", ""].join("\n"));
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    expect(s.get().quality).toMatchObject({ maxReviewRounds: 3, approvalRisks: ["high"] });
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
    expect(() => s.update({ runtimes: { claude: { enabled: false } } })).toThrow(
      /no AI on an enabled runtime/,
    );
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

  it("allows every default role to fall back to an enabled, isolated Codex", () => {
    const { s } = store();
    s.update({ runtimes: { codex: { enabled: true } } });
    for (const role of ROLES)
      for (const risk of [null, ...RISK_LEVELS]) {
        expect(
          resolveRole(s.get(), role, risk, { isolated: () => true, installed: (r) => r === "codex" }).runtime,
        ).toBe("codex");
      }
  });
  it("runs the judge on the runtime's strongest model by default", () => {
    const { s } = store();
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({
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
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({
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
      runtimes: { acp: { enabled: true } },
      roles: { judge: [{ runtime: "acp", tier: "reasoning", effort: "max" }] },
    });
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({ runtime: "acp", effort: null });
  });

  it("keeps the selected Codex effort", () => {
    const { s } = store();
    s.update({
      runtimes: { codex: { enabled: true } },
      roles: { judge: [{ runtime: "codex", tier: "reasoning", effort: "high" }] },
    });
    expect(resolveRole(s.get(), "judge", null)).toMatchObject({ runtime: "codex", effort: "high" });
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
    expect(resolveRole(s.get(), "handoff", null, (r: RuntimeId) => r !== "codex").runtime).toBe("claude");
  });
});

/** The old matrix's resolution (before ADR 0031), kept as the reference the converted list must agree with. */
function matrixResolve(
  s: Settings,
  matrix: Record<string, RoleAssignment[]>,
  role: Role,
  risk: Risk | null,
  isolated: (r: RuntimeId) => boolean,
): { runtime: RuntimeId; model: string; effort: string | null } | null {
  const needsIsolation = role === "fang" || role === "handoff";
  const usable = (matrix[role] ?? []).filter(
    (a) => s.runtimes[a.runtime].enabled && (!needsIsolation || isolated(a.runtime)),
  );
  const matching =
    usable.find((a) => a.risks && a.risks.length > 0 && risk !== null && a.risks.includes(risk)) ??
    usable.find((a) => !a.risks || a.risks.length === 0);
  if (!matching) return null;
  return {
    runtime: matching.runtime,
    model: matching.model ?? s.runtimes[matching.runtime].tiers[matching.tier],
    effort: matching.effort && matching.runtime === "claude" ? matching.effort : null,
  };
}

function resolveOrNull(s: Settings, role: Role, risk: Risk | null, isolated: (r: RuntimeId) => boolean) {
  try {
    const r = resolveRole(s, role, risk, isolated);
    return { runtime: r.runtime, model: r.model, effort: r.effort };
  } catch {
    return null;
  }
}

const legacy = YAML.parse(readFileSync(join(import.meta.dirname, "legacy-defaults.yaml"), "utf8")) as {
  runtimes: Settings["runtimes"];
  roles: Record<string, RoleAssignment[]>;
};

/** A defaults file of the old shape: today's defaults with the old runtimes and roles matrix instead of the AI list. */
function oldShapeStore(roles: Record<string, RoleAssignment[]>) {
  const dir = tempDir("settings");
  const current = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8")) as Record<string, unknown>;
  const { ais: _ais, routing: _routing, ...rest } = current;
  const defaultsFile = join(dir, "defaults.yaml");
  writeFileSync(defaultsFile, YAML.stringify({ ...rest, runtimes: legacy.runtimes, roles }));
  return new SettingsStore({
    defaultsFile,
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
}

/**
 * Every role and risk resolves as the matrix did, with Codex on or off and isolated or not. Work without a card
 * (no risk) is compared for roles without risk filters: those only ever run for a card.
 */
function expectSameAsMatrix(
  s: SettingsStore,
  matrix: Record<string, RoleAssignment[]>,
  /** Cells the comparison leaves out: their own test pins them. */
  skip: (role: Role, risk: Risk | null) => boolean = () => false,
) {
  const filtered = (role: Role) => (matrix[role] ?? []).some((a) => (a.risks ?? []).length > 0);
  for (const codex of [false, true]) {
    s.update({ runtimes: { codex: { enabled: codex } } });
    for (const isolatedCodex of [false, true]) {
      const isolated = (r: RuntimeId) => r !== "codex" || isolatedCodex;
      for (const role of ROLES)
        for (const risk of filtered(role) ? RISK_LEVELS : [null, ...RISK_LEVELS]) {
          if (skip(role, risk)) continue;
          const got = resolveOrNull(s.get(), role, risk, isolated);
          const want = matrixResolve(s.get(), matrix, role, risk, isolated);
          expect({ role, risk, codex, isolatedCodex, got }).toEqual({
            role,
            risk,
            codex,
            isolatedCodex,
            got: want,
          });
        }
    }
  }
}

describe("the AI list", () => {
  it("converts the old defaults' matrix to a list that resolves every role and risk the same", () => {
    const s = oldShapeStore(legacy.roles);
    expect(s.get().ais.length).toBeGreaterThan(0);
    expect(s.get().routing.cooldownMinutes).toBeGreaterThan(0);
    expectSameAsMatrix(s, legacy.roles);
  });

  it("writes defaults that resolve every role and risk as the old defaults' matrix did", () => {
    const { s } = store();
    // HEART-171 sends low-risk reviews to the cheaper sonnet on purpose: that cell no longer matches the old matrix.
    expectSameAsMatrix(s, legacy.roles, (role, risk) => role === "chew" && risk === "low");
    expect(resolveRole(s.get(), "chew", "low")).toMatchObject({ runtime: "claude", model: "sonnet" });
  });

  it("converts matrices with risk filters, chosen models and efforts the same way", () => {
    const matrix: Record<string, RoleAssignment[]> = {
      ...legacy.roles,
      fang: [
        { runtime: "claude", tier: "fast", risks: ["low"] },
        { runtime: "codex", tier: "standard", risks: ["medium", "high"] },
        { runtime: "claude", tier: "reasoning", model: "fable", effort: "high", risks: ["high"] },
        { runtime: "claude", tier: "standard" },
      ],
      chew: [
        { runtime: "claude", tier: "reasoning", model: "fable", risks: ["medium"] },
        { runtime: "claude", tier: "reasoning" },
      ],
      judge: [{ runtime: "claude", tier: "reasoning", effort: "max" }],
    };
    expectSameAsMatrix(oldShapeStore(matrix), matrix);
  });

  it("rejects entries with duplicate ids, an unknown auth kind or no capabilities", () => {
    const { s } = store();
    const [first, ...others] = s.get().ais;
    if (!first) throw new Error("no AI in the defaults");
    expect(() => s.update({ ais: [first, ...others, first] })).toThrow(/unique/);
    expect(() => s.update({ ais: [{ ...first, authKind: "password" }, ...others] })).toThrow();
    const { capabilities: _c, ...bare } = first;
    expect(() => s.update({ ais: [bare, ...others] })).toThrow();
  });
});

describe("routing a patch of the AI list (ADR 0031)", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const ai = (id: string, patch: Partial<LegacyAiEntry> = {}): LegacyAiEntry => ({
    id,
    runtime: "claude",
    model: id,
    family: "anthropic",
    authKind: "subscription",
    capabilities: caps,
    roles: ["fang", "chew"],
    riskCeiling: "high",
    ...patch,
  });
  function withList(...ais: LegacyAiEntry[]) {
    const { s } = store();
    // Every role keeps a fallback at the end so the list stays valid.
    s.update({ runtimes: { codex: { enabled: true } }, ais: [...ais, ai("last", { roles: [...ROLES] })] });
    return s.get();
  }

  it("skips an entry whose risk ceiling is below the card's risk", () => {
    const s = withList(ai("low-only", { riskCeiling: "low" }));
    expect(resolveRole(s, "fang", "low").ai).toBe("low-only");
    expect(resolveRole(s, "fang", "medium").ai).toBe("last");
    expect(resolveRole(s, "fang", null).ai).toBe("low-only");
  });

  it("gives executor roles only to entries with tool use and the sandbox", () => {
    const s = withList(
      ai("no-sandbox", { capabilities: { ...caps, sandbox: false }, roles: ["fang", "chew"] }),
      ai("no-tools", { capabilities: { ...caps, toolUse: false }, roles: ["fang", "handoff"] }),
    );
    expect(resolveRole(s, "fang", "low").ai).toBe("last");
    expect(resolveRole(s, "handoff", "low").ai).toBe("last");
    expect(resolveRole(s, "chew", "low").ai).toBe("no-sandbox");
  });

  it("skips entries on a disabled runtime and executors on a runtime that failed isolation", () => {
    const s = withList(ai("codex", { runtime: "codex", roles: ["fang", "chew"] }));
    expect(resolveRole(s, "fang", "high", (r: RuntimeId) => r !== "codex").ai).toBe("last");
    expect(resolveRole(s, "chew", "high", (r: RuntimeId) => r !== "codex").ai).toBe("codex");
    const off = { ...s, runtimes: { ...s.runtimes, codex: { ...s.runtimes.codex, enabled: false } } };
    expect(resolveRole(off, "chew", "high").ai).toBe("last");
  });

  it("skips an entry that rests after an availability failure, unless every eligible entry rests", () => {
    const s = withList(ai("first"));
    expect(resolveRole(s, "fang", "low", { cooling: (e: { id: string }) => e.id === "first" }).ai).toBe(
      "last",
    );
    expect(resolveRole(s, "fang", "low", { cooling: () => true }).ai).toBe("first");
  });

  it("gives a review to another family than the author's, and says when it cannot", () => {
    const s = withList(ai("claude-a"), ai("gpt", { runtime: "codex", family: "openai" }));
    const other = resolveRole(s, "chew", "high", { avoidFamily: "anthropic" });
    expect(other).toMatchObject({ ai: "gpt", sameFamily: false });
    const same = resolveRole(s, "chew", "high", {
      avoidFamily: "anthropic",
      cooling: (e: { id: string }) => e.id === "gpt",
    });
    expect(same).toMatchObject({ ai: "claude-a", sameFamily: true });
  });
});
