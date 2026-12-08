import type { RoleAssignment, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { describeAssignment, effortNote, modelChoices, withEffort, withModel, withRuntime } from "./models";

const runtimes: Settings["runtimes"] = {
  claude: {
    enabled: true,
    tiers: { reasoning: "opus", standard: "sonnet", fast: "haiku" },
    models: ["fable", "opus", "sonnet", "haiku"],
  },
  codex: { enabled: false, tiers: { reasoning: "default", standard: "default", fast: "default" } },
  fake: { enabled: false, tiers: { reasoning: "fake", standard: "fake", fast: "fake" } },
};

describe("models per action", () => {
  it("offers the tiers' models and the runtime's extra ones, Fable included, once each", () => {
    expect(modelChoices(runtimes, "claude")).toEqual(["opus", "sonnet", "haiku", "fable"]);
    expect(modelChoices(runtimes, "codex")).toEqual(["default"]);
  });

  it("sets Judge to fable/high", () => {
    const judge: RoleAssignment = { runtime: "claude", tier: "reasoning" };
    const chosen = withEffort(withModel(judge, "fable"), "high");
    expect(chosen).toEqual({ runtime: "claude", tier: "reasoning", model: "fable", effort: "high" });
    expect(describeAssignment(chosen, runtimes)).toBe("fable/high");
  });

  it("keeps Implement pinned to opus/high, the tier's own model", () => {
    const fang: RoleAssignment = { runtime: "claude", tier: "reasoning", risks: ["high"] };
    expect(withEffort(withModel(fang, "opus"), "high")).toEqual({ ...fang, model: "opus", effort: "high" });
  });

  it("goes back to the tier's model and the default effort when none is chosen", () => {
    const chosen: RoleAssignment = { runtime: "claude", tier: "reasoning", model: "fable", effort: "high" };
    expect(withEffort(withModel(chosen, ""), "")).toEqual({
      runtime: "claude",
      tier: "reasoning",
    });
  });

  it("keeps a high-risk filter when the model changes", () => {
    const review: RoleAssignment = { runtime: "claude", tier: "reasoning", risks: ["high"] };
    expect(withModel(review, "fable")).toEqual({ ...review, model: "fable" });
  });

  it("drops a model the new runtime does not offer", () => {
    const a: RoleAssignment = { runtime: "claude", tier: "reasoning", model: "fable", effort: "high" };
    expect(withRuntime(a, runtimes, "codex")).toEqual({
      runtime: "codex",
      tier: "reasoning",
      effort: "high",
    });
  });

  it("notes that a runtime without effort support ignores it", () => {
    expect(effortNote("claude")).toBeNull();
    expect(effortNote("codex")).toMatch(/ignored/);
    expect(describeAssignment({ runtime: "codex", tier: "reasoning", effort: "high" }, runtimes)).toBe(
      "default",
    );
  });
});
