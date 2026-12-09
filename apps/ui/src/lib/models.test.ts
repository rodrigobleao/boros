import type { RoleAssignment, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  describeAssignment,
  effortNote,
  inForce,
  modelChoices,
  pickableModels,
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

describe("the model in force", () => {
  const review: RoleAssignment[] = [
    { runtime: "codex", tier: "reasoning", risks: ["high"] },
    { runtime: "claude", tier: "reasoning", effort: "high" },
  ];
  const withCodex = { ...runtimes, codex: { ...runtimes.codex, enabled: true } };

  it("resolves an entry that names only a tier", () => {
    expect(inForce("head", [{ runtime: "claude", tier: "standard" }], runtimes)).toEqual([
      { risks: null, runs: { runtime: "claude", label: "sonnet" } },
    ]);
  });

  it("skips a tool that is off", () => {
    expect(inForce("chew", review, runtimes)).toEqual([
      { risks: null, runs: { runtime: "claude", label: "opus/high" } },
    ]);
  });

  it("splits by risk when a filtered entry applies", () => {
    expect(inForce("chew", review, withCodex)).toEqual([
      { risks: ["low", "medium"], runs: { runtime: "claude", label: "opus/high" } },
      { risks: ["high"], runs: { runtime: "codex", label: "default" } },
    ]);
  });

  it("skips a tool without a proven sandbox for implementing, not for reviewing", () => {
    const list: RoleAssignment[] = [
      { runtime: "codex", tier: "standard" },
      { runtime: "claude", tier: "standard" },
    ];
    const isolated = (r: string) => r !== "codex";
    expect(inForce("fang", list, withCodex, isolated)[0]?.runs?.runtime).toBe("claude");
    expect(inForce("chew", list, withCodex, isolated)[0]?.runs?.runtime).toBe("codex");
  });

  it("says when no enabled tool can take the action", () => {
    expect(inForce("head", [{ runtime: "codex", tier: "fast" }], runtimes)).toEqual([
      { risks: null, runs: null },
    ]);
  });

  it("offers what the tool reports besides the configured models, keeping the current one", () => {
    const a: RoleAssignment = { runtime: "codex", tier: "fast", model: "pinned" };
    expect(pickableModels(a, runtimes, ["gpt-x", "default"])).toEqual(["default", "gpt-x", "pinned"]);
  });
});
