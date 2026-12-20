import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AiEntry, RoutingRow, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SettingsStore } from "../settings/store";
import {
  resolveCell,
  resolveRisk,
  resolveRole,
  reviewRuleFor,
  secondReviewerFamily,
  skippedText,
} from "./resolve";

const brain = join(import.meta.dirname, "../../../../brain");

function store() {
  const dir = tempDir("routing");
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  });
}

const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};
const ai = (id: string, patch: Partial<AiEntry> = {}): AiEntry => ({
  id,
  runtime: "claude",
  model: id,
  family: "anthropic",
  authKind: "subscription",
  capabilities: caps,
  ...patch,
});
const row = (patch: Partial<RoutingRow>): RoutingRow => ({
  default: ["claude-opus"],
  low: null,
  medium: null,
  high: null,
  alternateFamily: false,
  ...patch,
});

/** Today's defaults with Codex on, these AIs added to the catalogue and these rows set. */
function settingsWith(ais: AiEntry[], rows: Partial<Settings["routing"]["matrix"]>): Settings {
  const s = store();
  s.update({
    runtimes: { codex: { enabled: true } },
    ais: [...s.get().ais, ...ais],
    routing: { matrix: rows },
  });
  return s.get();
}

describe("the routing matrix (ADR 0056)", () => {
  it("reviews a high-risk card with the AI of the high cell and a low-risk card with the low cell's", () => {
    // claude-fable is in the defaults' catalogue since the rescue role (HEART-112).
    const s = settingsWith([], {
      chew: row({ default: ["claude-opus"], high: ["claude-fable"], low: ["codex"] }),
    });
    expect(resolveRole(s, "chew", "high")).toMatchObject({
      ai: "claude-fable",
      runtime: "claude",
      model: "fable",
    });
    expect(resolveRole(s, "chew", "low")).toMatchObject({ ai: "codex", runtime: "codex", model: "default" });
  });

  it("uses the row default for an empty cell and says where each cell's chain comes from", () => {
    const s = settingsWith([], { judge: row({ default: ["claude-opus"], high: ["claude-sonnet"] }) });
    expect(resolveCell(s, "judge", "low")).toMatchObject({ source: "row", pick: "claude-opus" });
    expect(resolveCell(s, "judge", "high")).toMatchObject({ source: "cell", pick: "claude-sonnet" });
    expect(resolveCell(s, "judge", null)).toMatchObject({ source: "row", pick: "claude-opus" });
  });

  it("runs the next in the chain when the first rests, and says why the first was skipped", () => {
    const s = settingsWith([], { fang: row({ default: ["claude-opus", "claude-sonnet"] }) });
    const until = new Date("2026-12-09T15:00:00Z");
    const cell = resolveCell(s, "fang", "high", {
      cooling: (e) => e.id === "claude-opus",
      restingUntil: () => until,
    });
    expect(cell.pick).toBe("claude-sonnet");
    expect(cell.chain[0]).toMatchObject({
      ai: "claude-opus",
      state: "skipped",
      rules: [{ rule: "resting", detail: "rests until 2026-12-09T15:00:00.000Z" }],
    });
    expect(skippedText(cell)).toEqual(["`claude-opus` (rests until 2026-12-09T15:00:00.000Z)"]);
  });

  it("waits on the first usable AI when every one rests, and says so", () => {
    const s = settingsWith([], { fang: row({ default: ["claude-opus", "claude-sonnet"] }) });
    const cell = resolveCell(s, "fang", "low", { cooling: () => true });
    expect(cell).toMatchObject({ pick: "claude-opus", waits: true });
    expect(cell.chain[0]?.state).toBe("picked");
  });

  it("avoids the author's family only in a row that alternates, and shows the family rule", () => {
    const alternating = settingsWith([], {
      chew: row({ default: ["claude-opus", "codex"], alternateFamily: true }),
    });
    const other = resolveCell(alternating, "chew", "high", { avoidFamily: "anthropic" });
    expect(other.pick).toBe("codex");
    expect(other.chain[0]?.rules.map((r) => r.rule)).toEqual(["family"]);

    const fixed = settingsWith([], {
      chew: row({ default: ["claude-opus", "codex"], alternateFamily: false }),
    });
    const same = resolveCell(fixed, "chew", "high", { avoidFamily: "anthropic" });
    expect(same).toMatchObject({ pick: "claude-opus", avoidFamily: null, sameFamily: false });
    expect(same.chain.flatMap((l) => l.rules)).toEqual([]);
  });

  it("shows every rule that changes a pick: capability, isolation, not installed and a disabled runtime", () => {
    const s = settingsWith(
      [
        ai("no-sandbox", { capabilities: { ...caps, sandbox: false } }),
        ai("acp-ai", { runtime: "acp", model: "default", family: "opencode" }),
      ],
      { fang: row({ default: ["no-sandbox", "codex", "acp-ai", "claude-sonnet"] }) },
    );
    const cell = resolveCell(s, "fang", "medium", {
      isolated: (r) => r !== "codex",
      installed: (r) => r !== "acp",
    });
    expect(cell.pick).toBe("claude-sonnet");
    expect(cell.chain.map((l) => [l.ai, l.state, l.rules.map((r) => r.rule)])).toEqual([
      ["no-sandbox", "skipped", ["capability"]],
      ["codex", "skipped", ["isolation"]],
      ["acp-ai", "skipped", ["disabled", "not_installed"]],
      ["claude-sonnet", "picked", []],
    ]);
  });

  it("marks the links after the pick as fallbacks", () => {
    const s = settingsWith([], { judge: row({ default: ["claude-opus", "claude-sonnet"] }) });
    expect(resolveCell(s, "judge", "low").chain.map((l) => l.state)).toEqual(["picked", "fallback"]);
  });

  it("reviews a card's work avoiding the family of the fang row's pick at the same risk", () => {
    const s = settingsWith([], {
      fang: row({ default: ["claude-sonnet"] }),
      chew: row({ default: ["claude-opus", "codex"], alternateFamily: true }),
    });
    const chew = resolveRisk(s, "high").find((c) => c.role === "chew");
    expect(chew).toMatchObject({ avoidFamily: "anthropic", pick: "codex" });
  });

  it("rejects a matrix that names an AI missing from the catalogue", () => {
    const s = store();
    expect(() => s.update({ routing: { matrix: { judge: row({ default: ["nobody"] }) } } })).toThrow(
      /not in the list: "nobody"/,
    );
  });

  it("rejects a cell left without an AI on an enabled runtime", () => {
    const s = store();
    expect(() => s.update({ routing: { matrix: { judge: row({ high: ["codex"] }) } } })).toThrow(
      /role "judge" at high risk has no AI on an enabled runtime/,
    );
  });
});

describe("review routing rules (#1280)", () => {
  const sol = { runtime: "codex" as const, model: "sol", family: "openai" };
  const astraHigh = ai("codex-astra-high", {
    runtime: "codex",
    model: "astra",
    effort: "high",
    family: "openai",
  });
  /** The defaults (with their Sol rule) and an Astra High AI in the catalogue. */
  const withAstra = () => settingsWith([astraHigh], {});

  it("sends a medium-risk review of Sol's work to Astra High and names the rule", () => {
    const cell = resolveCell(withAstra(), "chew", "medium", { author: sol, avoidFamily: "openai" });
    expect(cell.pick).toBe("codex-astra-high");
    expect(cell.rule).toEqual({
      name: "astra-high-for-sol",
      prefers: "astra (high) on codex",
      applied: true,
      fallback: null,
    });
    expect(cell.chain[0]).toMatchObject({ ai: "codex-astra-high", state: "picked" });
    // Chosen on purpose, so not reported as a review that found no reviewer of another family.
    expect(cell.sameFamily).toBe(false);
    expect(cell.chain.slice(1).every((l) => l.state === "fallback")).toBe(true);
  });

  it("goes down the chain and says why when Astra is not in the catalogue", () => {
    const cell = resolveCell(settingsWith([], {}), "chew", "medium", { author: sol });
    expect(cell.pick).toBe("claude-opus");
    expect(cell.rule?.applied).toBe(false);
    expect(cell.rule?.fallback).toBe("no AI of the catalogue plays astra (high) on codex");
  });

  it("goes down the chain and says why when Astra rests after a used-up quota", () => {
    const until = new Date("2026-12-18T10:00:00Z");
    const cell = resolveCell(withAstra(), "chew", "medium", {
      author: sol,
      cooling: (e) => e.id === "codex-astra-high",
      restingUntil: () => until,
    });
    expect(cell.pick).toBe("claude-opus");
    expect(cell.rule?.applied).toBe(false);
    expect(cell.rule?.fallback).toBe(
      "`codex-astra-high` cannot take it (rests until 2026-12-18T10:00:00.000Z)",
    );
  });

  it("does not apply to a low- or high-risk review", () => {
    for (const risk of ["low", "high"] as const) {
      const cell = resolveCell(withAstra(), "chew", risk, { author: sol });
      expect(cell.rule).toBeUndefined();
      expect(cell.pick).not.toBe("codex-astra-high");
    }
  });

  it("does not apply to work by an implementer other than Sol", () => {
    const author = { runtime: "claude" as const, model: "sonnet", family: "anthropic" };
    const cell = resolveCell(withAstra(), "chew", "medium", { author });
    expect(cell.rule).toBeUndefined();
    expect(cell.pick).toBe("claude-opus");
  });

  it("does not apply to roles other than review", () => {
    expect(reviewRuleFor(withAstra(), "fang", "medium", sol)).toBeNull();
  });

  it("keeps the family rule when the rule asks for another family", () => {
    const s = store();
    s.update({
      runtimes: { codex: { enabled: true } },
      ais: [...s.get().ais, astraHigh],
      routing: { reviewRules: { "astra-high-for-sol": { otherFamily: true } } },
    });
    const cell = resolveCell(s.get(), "chew", "medium", { author: sol, avoidFamily: "openai" });
    expect(cell.pick).toBe("claude-opus");
    expect(cell.rule?.fallback).toBe("`codex-astra-high` is of the author's family (openai)");
  });

  it("prefers Astra nowhere once the rule is removed from settings", () => {
    const s = store();
    s.update({
      runtimes: { codex: { enabled: true } },
      ais: [...s.get().ais, astraHigh],
      routing: { reviewRules: { "astra-high-for-sol": null } },
    });
    const cell = resolveCell(s.get(), "chew", "medium", { author: sol });
    expect(cell.rule).toBeUndefined();
    expect(cell.pick).toBe("claude-opus");
  });

  it("names no vendor model in the routing code: the preference lives only in the defaults", () => {
    const code = ["routing/resolve.ts", "sessions/manager.ts", "pipeline/runner/reviewing.ts"].map((f) =>
      readFileSync(join(import.meta.dirname, "..", f), "utf8"),
    );
    for (const text of code) expect(text).not.toMatch(/\b(astra|sol)\b/i);
  });
});

describe("the second reviewer of a dual first review (boros#1522)", () => {
  /** The default matrix's review row with Codex on: the second reviewer avoids the first one's family. */
  const pair = (risk: "medium" | "high", installed: (runtime: string) => boolean) => {
    const s = settingsWith([], {});
    const first = resolveCell(s, "chew", risk, { avoidFamily: "anthropic", installed });
    const family = s.ais.find((e) => e.id === first.pick)?.family ?? null;
    const second = resolveCell(s, "chew", risk, { avoidFamily: family, installed });
    return { first, second, family: (id: string | null) => s.ais.find((e) => e.id === id)?.family };
  };

  it.each(["medium", "high"] as const)(
    "picks two families for a %s-risk card when the review row has them",
    (risk) => {
      const t = pair(risk, (runtime) => runtime === "claude" || runtime === "codex");
      expect(t.family(t.first.pick)).toBe("openai");
      expect(t.family(t.second.pick)).toBe("anthropic");
      expect(t.second.sameFamily).toBe(false);
    },
  );

  it("falls back to the first reviewer's family, saying so, when no other family is usable", () => {
    const t = pair("medium", (runtime) => runtime === "claude");
    expect(t.first.pick).toBe(t.second.pick);
    expect(t.second.sameFamily).toBe(true);
  });
});

describe("secondReviewerFamily (boros#1533)", () => {
  /** The default matrix's review row; Codex installed or not. */
  const codexOn = (on: boolean) => ({
    installed: (runtime: string) => runtime === "claude" || (on && runtime === "codex"),
  });

  it("names the other family when the review row has two usable", () => {
    const s = settingsWith([], {});
    expect(secondReviewerFamily(s, "medium", "anthropic", codexOn(true))).toBe("openai");
    expect(secondReviewerFamily(s, "high", "openai", codexOn(true))).toBe("anthropic");
  });

  it("is null when only the first reviewer's family is usable", () => {
    const s = settingsWith([], {});
    expect(secondReviewerFamily(s, "medium", "anthropic", codexOn(false))).toBeNull();
  });

  it("is null when every AI of another family rests", () => {
    const s = settingsWith([], {});
    const family = (id: string) => s.ais.find((e) => e.id === id)?.family;
    expect(
      secondReviewerFamily(s, "high", "anthropic", {
        ...codexOn(true),
        cooling: (e) => family(e.id) !== "anthropic",
      }),
    ).toBeNull();
  });
});
