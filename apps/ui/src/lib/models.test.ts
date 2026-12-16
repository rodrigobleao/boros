import type { AiEntry, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { describeEntry, effortNote, modelChoices, withEffort, withModel } from "./models";

const runtimes: Settings["runtimes"] = {
  claude: {
    enabled: true,
    tiers: { reasoning: "opus", standard: "sonnet", fast: "haiku" },
    models: ["fable", "opus", "sonnet", "haiku"],
  },
  codex: { enabled: false, tiers: { reasoning: "default", standard: "default", fast: "default" } },
  fake: { enabled: false, tiers: { reasoning: "fake", standard: "fake", fast: "fake" } },
  acp: {
    enabled: false,
    tiers: { reasoning: "default", standard: "default", fast: "default" },
    command: ["opencode", "acp"],
    stateDirs: [],
    domains: [],
    env: {},
  },
};

const judge: AiEntry = {
  id: "claude-opus",
  runtime: "claude",
  model: "opus",
  family: "anthropic",
  authKind: "subscription",
  capabilities: {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  },
};

describe("an AI of the catalogue", () => {
  it("offers the tiers' models and the runtime's extra ones, Fable included, once each", () => {
    expect(modelChoices(runtimes, "claude")).toEqual(["opus", "sonnet", "haiku", "fable"]);
    expect(modelChoices(runtimes, "codex")).toEqual(["default"]);
  });

  it("sets an entry to fable/high", () => {
    const chosen = withEffort(withModel({ ...judge, tier: "reasoning" }, "fable"), "high");
    expect(chosen).toEqual({ ...judge, model: "fable", effort: "high" });
    expect(describeEntry(chosen)).toBe("fable/high");
  });

  it("keeps the model when none is typed and goes back to the default effort", () => {
    const chosen = { ...judge, effort: "high" as const };
    expect(withEffort(withModel(chosen, " "), "")).toEqual(judge);
  });

  it("shows the selected Codex effort", () => {
    expect(effortNote("codex")).toBeNull();
    expect(describeEntry({ ...judge, runtime: "codex", model: "gpt-5", effort: "high" })).toBe("gpt-5/high");
  });

  it("notes that a runtime without effort support ignores it", () => {
    expect(effortNote("claude")).toBeNull();
    expect(effortNote("acp")).toMatch(/ignored/);
    expect(describeEntry({ ...judge, runtime: "acp", model: "default", effort: "high" })).toBe("default");
  });
});
