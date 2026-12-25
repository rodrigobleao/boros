import { EffectIdSchema, EffectSchema, type GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutGates } from "./carry-out-gates.ts";
import type { PendingEffect } from "./ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "./project.ts";
import { FakeChecks } from "./testing/checks.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { stream } from "./testing/requests.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

/** The same project, with checks at its remote as well. */
const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", certain: ["tests"] },
});

/** The gates of a step of one project, asked in a workspace that is there. */
async function gatesAnswering(project: ProjectConfig, outcome: GateOutcome) {
  const checks = new FakeChecks();
  const app = testApplication({ project, checks });
  app.world.onGates = () => outcome;
  await app.workspaces.prepare(project, stream);
  return { answer: await carryOutGates(app, project, gatesOf), app, checks };
}

describe("the gates of this machine, of a project with checks at its remote", () => {
  it("say that they passed and that those checks are next, and take nothing to the remote themselves", async () => {
    const { answer, app, checks } = await gatesAnswering(checked, { kind: "passed" });
    expect(answer).toEqual({ type: "ReportLocalGatesPassed" });
    expect(app.world.rounds).toHaveLength(1);
    expect(app.world.candidates.offered).toEqual([]);
    expect(checks.judged).toEqual([]);
  });

  it("end the round when they refuse the work, as they do of a project with no such checks", async () => {
    const refusal = { kind: "failed", gate: "tests", detail: "1 failed" } as const;
    const { answer, checks } = await gatesAnswering(checked, refusal);
    // Which check is certain is said of the ones at the remote, and not of a gate here of the same name.
    expect(answer).toEqual({ type: "ReportGates", outcome: refusal });
    expect(await gatesAnswering(TEST_PROJECT, refusal)).toMatchObject({ answer });
    expect(checks.judged).toEqual([]);
  });

  it("end the round when they pass and the project has no such checks", async () => {
    const { answer } = await gatesAnswering(TEST_PROJECT, { kind: "passed" });
    expect(answer).toEqual({
      type: "ReportGates",
      outcome: { kind: "passed", commit: "0000000000000000000000000000000000000001", gates: ["tests"] },
    });
  });
});
