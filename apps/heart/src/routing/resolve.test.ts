import { join } from "node:path";
import type { AiEntry, RoutingRow, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SettingsStore } from "../settings/store";
import { resolveCell, resolveRisk, resolveRole, skippedText } from "./resolve";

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

describe("the routing matrix (ADR 0051)", () => {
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
