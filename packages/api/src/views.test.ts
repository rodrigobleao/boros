import { runUntilIdle, streamOf } from "@boros/application";
import {
  handClock,
  oneStep,
  plan,
  stream,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { InstantSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { openApiOf } from "./openapi.ts";
import { ROUTES } from "./routes.ts";
import { StreamViewSchema, viewOf } from "./views.ts";

const strongest = { runtime: "fake", model: "the-strongest" };
const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
const diagnosed = PolicySchema.parse({
  ...oneAttempt,
  routes: { ...TEST_POLICY.routes, diagnose: strongest },
});

/** The view of a stream whose only attempt gave up, while whoever is asked next is out of quota. */
async function viewUnder(policy: typeof oneAttempt) {
  const clock = handClock();
  const app = testApplication({ policy, clock });
  const until = InstantSchema.parse(clock.now() + 60_000);
  const postponed = { kind: "postponed", until, why: "Out of quota." } as const;
  app.world.onRun = () => ({ kind: "failed", why: "It does not build." });
  app.world.onDiagnose = () => postponed;
  app.world.onReplan = () => postponed;
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const reading = await streamOf(app, TEST_PROJECT, stream);
  if (!reading) throw new Error("The stream was not found.");
  return { view: viewOf(reading), until };
}

describe("the view of a stream whose step keeps failing", () => {
  it("says that it waits to hear why, at which step, and for which runtime", async () => {
    const { view, until } = await viewUnder(diagnosed);
    expect(StreamViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      status: "diagnosing",
      step: 1,
      steps: 1,
      attempt: 1,
      waitingFor: { runtime: "fake", until, why: "Out of quota." },
      sessions: 2,
    });
  });

  it("says that it waits for a new plan of what is left, and for which runtime", async () => {
    const { view, until } = await viewUnder(oneAttempt);
    expect(StreamViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      status: "replanning",
      step: 1,
      steps: 1,
      waitingFor: { runtime: "fake", until, why: "Out of quota." },
      sessions: 2,
    });
  });
});

describe("the document of the API", () => {
  it("describes the report with the ladder that a failing step climbs, rung by rung", () => {
    const document = JSON.stringify(openApiOf(ROUTES, "0.5.0-test"));
    for (const name of ["ladder", "attempts", "rescue", "contenders", "replan", "reached", "solved"]) {
      expect(document).toContain(`"${name}"`);
    }
    expect(document).not.toContain('"rescuedAndMerged"');
  });
});
