import { type CellResolution, ROLES, RoutingState, type RuntimeTool } from "@boros/shared";
import { expect, it } from "vitest";
import { overview, setupInfo } from "./ai-overview";
import { addChoices, newAi } from "./routing";

const tool: RuntimeTool = {
  runtime: "codex",
  enabled: false,
  installed: true,
  version: null,
  detail: "",
  login: "ok",
  isolated: true,
  authKind: "subscription",
  modelsSource: "reported",
  models: ["gpt-one", "gpt-two"],
};

it("shows every role, ordered alternatives, skipped reasons and recovery", () => {
  const link = {
    ai: "one",
    model: "gpt-one",
    runtime: "codex",
    family: null,
    effort: null,
    rules: [],
  } as const;
  const cells: CellResolution[] = ROLES.map((role) => ({
    role,
    risk: null,
    source: "cell",
    alternateFamily: false,
    avoidFamily: null,
    waits: false,
    sameFamily: false,
    pick: role === "fang" ? null : "one",
    chain:
      role === "fang"
        ? []
        : [
            {
              ...link,
              ai: "old",
              model: null,
              state: "skipped",
              rules: [{ rule: "disabled", detail: "runtime off" }],
            },
            { ...link, state: "picked", rules: [] },
            { ...link, ai: "two", model: "gpt-two", state: "fallback", rules: [] },
            { ...link, ai: "three", model: "gpt-three", state: "fallback", rules: [] },
          ],
  }));
  const state = RoutingState.parse({
    cells,
    matrix: Object.fromEntries(
      ROLES.map((role) => [
        role,
        { default: ["one"], low: null, medium: null, high: null, alternateFamily: false },
      ]),
    ),
    catalogue: [],
    runtimes: [tool],
    addable: [],
  });
  const rows = overview(state);
  expect(rows.map((r) => r.role)).toEqual(ROLES);
  expect(rows.find((r) => r.role === "head")).toMatchObject({
    pick: "gpt-one via codex",
    fallbacks: ["gpt-two via codex", "gpt-three via codex"],
    skips: ["Skipped old because its runtime is off."],
  });
  expect(rows.find((r) => r.role === "fang")?.pick).toMatch(/No usable AI.*Advanced/);
});

it("shows a different pick at a risk that inherits its chain", () => {
  const link = { ai: "one", model: "gpt-one", runtime: "codex", family: "openai", effort: null } as const;
  const other = { ...link, ai: "two", model: "sonnet", runtime: "claude", family: "anthropic" } as const;
  const base: CellResolution = {
    role: "chew",
    risk: null,
    source: "cell",
    alternateFamily: true,
    avoidFamily: "anthropic",
    waits: false,
    sameFamily: false,
    pick: "one",
    chain: [
      { ...link, state: "picked", rules: [] },
      { ...other, state: "fallback", rules: [] },
    ],
  };
  const rows = overview({
    cells: [
      base,
      { ...base, risk: "low", source: "row" },
      {
        ...base,
        risk: "high",
        source: "row",
        avoidFamily: "openai",
        pick: "two",
        chain: [
          { ...link, state: "skipped", rules: [{ rule: "family", detail: "same as the author" }] },
          { ...other, state: "picked", rules: [] },
        ],
      },
    ],
  });
  expect(rows.map(({ risk, pick }) => [risk, pick])).toEqual([
    [null, "gpt-one via codex"],
    ["high", "sonnet via claude"],
  ]);
});

it("shows the first unfinished setup action and unknown quota", () => {
  const steps = ["install", "login", "isolate", "enable"] as const;
  for (let i = 0; i <= steps.length; i++) {
    const setup = steps.map((step, j) => ({ step, done: j < i, action: `Please ${step}` }));
    expect(setupInfo({ ...tool, setup, quota: null })).toEqual({
      instruction: setup[i]?.action ?? "Ready",
      quota: "unknown",
    });
  }
});

it("adds each reported GPT model with its exact Codex id", () => {
  const choices = addChoices(
    tool.models.map((model) => ({ model, runtime: tool.runtime, authKind: tool.authKind })),
    [],
  );
  expect(choices.map((c) => newAi([], c))).toMatchObject(
    tool.models.map((model) => ({ runtime: "codex", model })),
  );
});
