import { type CellResolution, ROLES, type RuntimeTool } from "@boros/shared";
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
  const rows = overview({ cells });
  expect(rows.map((r) => r.role)).toEqual(ROLES);
  expect(rows.find((r) => r.role === "head")).toMatchObject({
    pick: "gpt-one via codex",
    fallbacks: ["gpt-two via codex", "gpt-three via codex"],
    skips: ["Skipped old because its runtime is off."],
  });
  expect(rows.find((r) => r.role === "fang")?.pick).toMatch(/No usable AI.*Advanced/);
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
