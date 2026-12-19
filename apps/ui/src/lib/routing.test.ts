import type { AiEntry, AiPerformance, CellResolution, RoutingRow } from "@boros/shared";
import { RoutingMatrix, SCOPE_ROW_DEFAULT } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  addChoices,
  applyRoutingPatch,
  cellChain,
  cellName,
  cellRules,
  cellsUsing,
  figuresText,
  linkFigures,
  moveLink,
  newAi,
  removalQuestion,
  removeAi,
  routingPatch,
  setCell,
  sourceLabel,
  toggleAlternation,
  unusableWarning,
} from "./routing";

const row = (patch: Partial<RoutingRow> = {}): RoutingRow => ({
  default: ["opus"],
  low: null,
  medium: null,
  high: null,
  alternateFamily: false,
  ...patch,
});
const matrix: RoutingMatrix = {
  head: row(),
  interview: row(),
  planning: row(),
  fang: row({ default: ["sonnet", "codex"], high: ["sonnet"] }),
  chew: row({ default: ["opus", "codex"], high: ["fable"], low: ["codex"], alternateFamily: true }),
  handoff: row({ default: ["codex", "sonnet"] }),
  mechanical: row({ default: ["haiku"] }),
  judge: row(),
  rescue: row({ default: ["fable", "opus"] }),
  scope: row({ default: ["haiku", "sonnet"] }),
  operator: row(),
};
const ai = (id: string, runtime: AiEntry["runtime"] = "claude"): AiEntry => ({
  id,
  runtime,
  model: id,
  family: "anthropic",
  authKind: "subscription",
  capabilities: { toolUse: true, contextWindow: 1, reasoning: true, sandbox: true, web: true, resume: true },
});
const ais = ["opus", "sonnet", "haiku", "fable"].map((id) => ai(id)).concat(ai("codex", "codex"));

describe("the routing matrix editor", () => {
  it("says whether a cell is set here or inherited from the row default", () => {
    expect(cellChain(matrix, "chew", "high")).toEqual({ chain: ["fable"], source: "cell" });
    expect(cellChain(matrix, "chew", "medium")).toEqual({ chain: ["opus", "codex"], source: "row" });
    expect(sourceLabel("high", "cell")).toBe("set here");
    expect(sourceLabel("medium", "row")).toBe("inherited from the row default");
  });

  it("sets a cell, and an empty chain makes it inherit again", () => {
    const set = setCell(matrix, "judge", "high", ["fable", "fable", "opus"]);
    expect(set.judge.high).toEqual(["fable", "opus"]);
    expect(setCell(set, "judge", "high", []).judge.high).toBeNull();
  });

  it("never empties a row default", () => {
    expect(setCell(matrix, "judge", null, []).judge.default).toEqual(["opus"]);
  });

  it("switches a row's family alternation", () => {
    expect(toggleAlternation(matrix, "chew").chew.alternateFamily).toBe(false);
    expect(toggleAlternation(matrix, "fang").fang.alternateFamily).toBe(true);
  });

  it("moves links within their chain, never past its ends", () => {
    expect(moveLink(["a", "b"], 1, -1)).toEqual(["b", "a"]);
    expect(moveLink(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });

  it("shows the rescue row and lets its chain be reordered (HEART-112)", () => {
    expect(cellName("rescue", null)).toBe("Rescue review round · row default");
    const { chain } = cellChain(matrix, "rescue", "high");
    expect(setCell(matrix, "rescue", null, moveLink(chain, 1, -1)).rescue.default).toEqual(["opus", "fable"]);
  });

  it("shows the scope narrowing row on its cheap chain (FIX-234)", () => {
    expect(cellName("scope", null)).toBe("Scope narrowing · row default");
    expect(cellChain(matrix, "scope", "high").chain).toEqual(["haiku", "sonnet"]);
  });

  it("gives a matrix without a scope row the cheap default chain (FIX-234)", () => {
    const { scope: _scope, ...older } = matrix;
    expect(RoutingMatrix.parse(older).scope).toEqual(SCOPE_ROW_DEFAULT);
    expect(SCOPE_ROW_DEFAULT.default).toEqual(["claude-haiku", "claude-sonnet"]);
  });

  it("names the cells that use an AI before removing it", () => {
    const cells = cellsUsing(matrix, "codex");
    expect(cells).toEqual([
      { role: "fang", risk: null },
      { role: "chew", risk: null },
      { role: "chew", risk: "low" },
      { role: "handoff", risk: null },
    ]);
    expect(removalQuestion("codex", cells)).toBe(
      "Remove codex? It leaves these cells: Implement · row default, Review · row default, Review · low risk, Handoff · row default.",
    );
  });

  it("removes an AI from the catalogue and every chain, a cell left empty inheriting the row default", () => {
    const r = removeAi(ais, matrix, "codex");
    if (!r.ok) throw new Error(r.reason);
    expect(r.ais.map((e) => e.id)).not.toContain("codex");
    expect(r.matrix.chew.low).toBeNull();
    expect(r.matrix.chew.default).toEqual(["opus"]);
    expect(r.matrix.handoff.default).toEqual(["sonnet"]);
  });

  it("refuses to remove the only AI of a row default", () => {
    const r = removeAi(ais, matrix, "haiku");
    expect(r).toEqual({
      ok: false,
      reason: expect.stringMatching(/only AI of Mechanical tasks · row default/),
    });
  });

  it("adds an AI under an unused id, offering only subscription or local models not in the list yet", () => {
    const added = newAi(ais, { runtime: "codex", model: "codex", authKind: "subscription" });
    expect(added).toMatchObject({ id: "codex-codex", family: "openai", runtime: "codex" });
    expect(newAi([...ais, added], { runtime: "codex", model: "codex", authKind: "subscription" }).id).toBe(
      "codex-codex-2",
    );
    const offered = addChoices(
      [
        { runtime: "claude", model: "opus", authKind: "subscription" },
        { runtime: "claude", model: "fable-2", authKind: "subscription" },
        { runtime: "acp", model: "x", authKind: "apiKey" },
      ],
      ais,
    );
    expect(offered).toEqual([{ runtime: "claude", model: "fable-2", authKind: "subscription" }]);
  });

  it("warns before saving a matrix that leaves a role with no usable AI", () => {
    expect(unusableWarning([])).toBeNull();
    expect(unusableWarning([{ role: "chew", risk: "high" }])).toMatch(
      /^No usable AI for: Review · high risk\./,
    );
  });

  it("shows every rule that changed a cell's pick, once each, never a fallback's", () => {
    const cell: CellResolution = {
      role: "chew",
      risk: "high",
      source: "cell",
      alternateFamily: true,
      avoidFamily: "anthropic",
      pick: "codex",
      waits: false,
      sameFamily: false,
      chain: [
        {
          ai: "a",
          runtime: "claude",
          model: "a",
          family: "x",
          effort: null,
          state: "skipped",
          rules: [
            { rule: "resting", detail: "" },
            { rule: "family", detail: "" },
          ],
        },
        {
          ai: "b",
          runtime: "claude",
          model: "b",
          family: "x",
          effort: null,
          state: "skipped",
          rules: [{ rule: "resting", detail: "" }],
        },
        { ai: "codex", runtime: "codex", model: "d", family: "y", effort: null, state: "picked", rules: [] },
        {
          ai: "c",
          runtime: "acp",
          model: "c",
          family: "z",
          effort: null,
          state: "fallback",
          rules: [{ rule: "not_installed", detail: "" }],
        },
      ],
    };
    expect(cellRules(cell)).toEqual(["resting", "family"]);
  });
});

describe("the figures of a link", () => {
  const figures = (patch: Partial<AiPerformance> = {}): AiPerformance => ({
    ai: "opus",
    runtime: "claude",
    model: "opus",
    role: "fang",
    successRate: 2 / 3,
    costPerMergedCardUsd: 1.5,
    samples: 6,
    ...patch,
  });

  it("shows the success rate, the cost per merged card and the sample count", () => {
    expect(figuresText("fang", figures())).toBe("67% success · $1.50 per merged card · 6 samples");
  });

  it("says too few without a success rate, and still counts the samples", () => {
    expect(figuresText("fang", figures({ successRate: null, samples: 1 }))).toBe(
      "success: too few · $1.50 per merged card · 1 sample",
    );
  });

  it("says an unknown cost is unknown, never zero", () => {
    expect(figuresText("fang", figures({ costPerMergedCardUsd: null }))).toBe(
      "67% success · cost per merged card: unknown · 6 samples",
    );
  });

  it("says a role with no card attribution has no card data", () => {
    expect(figuresText("mechanical", figures({ role: "mechanical", samples: 0 }))).toBe(
      "no card data · 0 samples",
    );
  });

  it("finds the figures of an AI in a role", () => {
    const all = [figures(), figures({ role: "chew", samples: 9 })];
    expect(linkFigures(all, "chew", "opus")?.samples).toBe(9);
    expect(linkFigures(all, "chew", "codex")).toBeUndefined();
    expect(linkFigures(undefined, "chew", "opus")).toBeUndefined();
  });
});

it("preserves every other routing chain when editing one risk", () => {
  expect(setCell(matrix, "fang", "high", ["codex"])).toEqual({
    ...matrix,
    fang: { ...matrix.fang, high: ["codex"] },
  });
});

it("saves only edited chains from a draft even after another tab changes the same row", () => {
  const draft = setCell(matrix, "fang", "high", ["codex"]);
  const latest = setCell(matrix, "fang", null, ["opus", "sonnet"]);
  const patch = routingPatch(matrix, draft);
  expect(patch).toEqual({ fang: { high: ["codex"] } });
  expect(applyRoutingPatch(latest, patch)).toEqual({
    ...latest,
    fang: { ...latest.fang, high: ["codex"] },
  });
});

it("saves explicit inheritance and family changes while omitting reverted edits", () => {
  const inherited = setCell(matrix, "chew", "high", null);
  const toggled = toggleAlternation(inherited, "chew");
  const reverted = setCell(setCell(toggled, "fang", "high", ["codex"]), "fang", "high", ["sonnet"]);
  expect(routingPatch(matrix, reverted)).toEqual({ chew: { high: null, alternateFamily: false } });
});

it("previews inheritance against the current default while keeping other edits to the row", () => {
  const latest = setCell(matrix, "chew", null, ["haiku"]);
  const merged = applyRoutingPatch(latest, { chew: { high: null, alternateFamily: false } });
  expect(cellChain(merged, "chew", "high")).toEqual({ chain: ["haiku"], source: "row" });
  expect(merged.chew).toEqual({ ...latest.chew, high: null, alternateFamily: false });
  expect(latest.chew.high).toEqual(["fable"]);
});
