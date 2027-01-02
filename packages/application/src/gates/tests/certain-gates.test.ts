import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { carryOutGates } from "../carry-out-gates.ts";

const gatesOfStep: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

const REFUSAL = { kind: "failed", gate: "build", detail: "1 failed" };

describe("a gate that refuses under the name of a command of the setup", () => {
  it.each([
    { told: "certain when only the gate is", certain: true, outcome: { ...REFUSAL, certain: true } },
    { told: "not certain when only the setup is", certain: false, outcome: REFUSAL },
  ])("is reported as $told", async ({ certain, outcome }) => {
    const project = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      setup: [{ name: "build", command: ["make"], certain: !certain }],
      gates: [{ name: "build", command: ["make", "check"], certain }],
    });
    const app = testApplication({ project });
    app.world.onGate = ({ command }) =>
      command.includes("check") ? { kind: "refused", printed: "1 failed" } : { kind: "passed" };
    await app.workspaces.prepare(project, stream);

    expect(await carryOutGates(app, project, gatesOfStep, { purpose: "step" })).toEqual({
      type: "ReportGates",
      outcome: { ...outcome, times: timesOfFakeGates("build", "build") },
    });
  });
});
