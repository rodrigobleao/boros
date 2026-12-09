import type { AiEntry, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  describeEntry,
  effortNote,
  modelChoices,
  moveEntry,
  newEntry,
  toggleRole,
  withEffort,
  withModel,
  withRuntime,
} from "./models";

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
  roles: ["judge"],
  riskCeiling: "high",
};

describe("the AI list editor", () => {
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

  it("keeps a model the new runtime offers, and takes its standard model otherwise", () => {
    expect(withRuntime({ ...judge, model: "default" }, runtimes, "codex").model).toBe("default");
    expect(withRuntime(judge, runtimes, "codex")).toMatchObject({ runtime: "codex", model: "default" });
  });

  it("gives and takes roles", () => {
    expect(toggleRole(judge, "chew").roles).toEqual(["judge", "chew"]);
    expect(toggleRole(judge, "judge").roles).toEqual([]);
  });

  it("moves entries up and down the list, never past its ends", () => {
    const a = { ...judge, id: "a" };
    const b = { ...judge, id: "b" };
    expect(moveEntry([a, b], 1, -1).map((e) => e.id)).toEqual(["b", "a"]);
    expect(moveEntry([a, b], 0, -1).map((e) => e.id)).toEqual(["a", "b"]);
    expect(moveEntry([a, b], 1, 1).map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("adds an entry under an unused id", () => {
    const first = newEntry([], runtimes, "claude");
    expect(first).toMatchObject({ id: "claude-sonnet", model: "sonnet", family: "anthropic", roles: [] });
    expect(newEntry([first], runtimes, "claude").id).toBe("claude-sonnet-2");
  });

  it("notes that a runtime without effort support ignores it", () => {
    expect(effortNote("claude")).toBeNull();
    expect(effortNote("codex")).toMatch(/ignored/);
    expect(describeEntry({ ...judge, runtime: "codex", model: "default", effort: "high" })).toBe("default");
  });
});
