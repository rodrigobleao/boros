import { describe, expect, it } from "vitest";
import { AiPerformance } from "./routing";

const figures = {
  ai: "claude-opus",
  runtime: "claude",
  model: "opus",
  role: "fang",
  successRate: null,
  costPerMergedCardUsd: null,
  samples: 0,
};

describe("the figures of an AI in a role", () => {
  it("accepts unknown figures as null", () => {
    expect(AiPerformance.parse(figures)).toEqual(figures);
  });

  it("rejects a success rate above one", () => {
    expect(AiPerformance.safeParse({ ...figures, successRate: 1.5 }).success).toBe(false);
  });

  it("rejects figures without a sample count", () => {
    const { samples: _samples, ...rest } = figures;
    expect(AiPerformance.safeParse(rest).success).toBe(false);
  });
});

import { RoutingState } from "./routing";
import { ROLES } from "./settings";

it("parses routing responses without setup or explanations", () => {
  const matrix = Object.fromEntries(
    ROLES.map((role) => [
      role,
      { default: ["codex"], low: null, medium: null, high: null, alternateFamily: false },
    ]),
  );
  const legacy = {
    matrix,
    cells: [],
    addable: [],
    catalogue: [
      {
        ai: {
          id: "codex",
          runtime: "codex",
          model: "default",
          family: "openai",
          authKind: "subscription",
          capabilities: {
            toolUse: true,
            contextWindow: 200000,
            reasoning: true,
            sandbox: true,
            web: true,
            resume: true,
          },
        },
        health: { state: "disabled", restingUntil: null },
        quota: null,
      },
    ],
    runtimes: [
      {
        runtime: "codex",
        installed: true,
        isolated: false,
        enabled: false,
        login: "ok",
        detail: "",
        version: null,
        models: ["default"],
        authKind: "subscription",
      },
    ],
  };
  expect(RoutingState.parse(legacy)).toEqual(legacy);
});
