import { type RunEnding, type RunRequest, runUntilIdle } from "@boros/application";
import {
  historyOf,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  TEST_POLICY,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { endedInError, init, invalidRequest, WORDS_OF_INVALID_REQUEST } from "../testing/messages.ts";
import { reportOf } from "../testing/observe.ts";

type Purpose = RunRequest["purpose"];

const strongest = { runtime: "fake", model: "claude-opus-5-6" };

const policy = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  review: { fromTier: "T0" },
  routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest },
});

const endingReadFrom = (words: string): RunEnding =>
  reportOf([init, invalidRequest(words), endedInError(words)]).ending;

function endSessionsOf(app: TestApplication, purpose: Purpose, times: number, ending: RunEnding): void {
  let left = times;
  app.world.onSession = (request) => {
    if (left === 0 || request.purpose !== purpose) return undefined;
    left -= 1;
    return ending;
  };
}

const startPlanning = (app: TestApplication): Promise<unknown> => open(app, stream);
const startStep = (app: TestApplication): Promise<unknown> => plan(app, stream, oneStep);
const startStepThatFailsOnce = (app: TestApplication): Promise<unknown> => {
  let runs = 0;
  app.world.onRun = () => {
    runs += 1;
    return runs === 1
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "It builds." };
  };
  return startStep(app);
};

const SPENT = [
  "PlanningFailed",
  "RunFailed",
  "RunWithoutTurn",
  "DiagnosisFailed",
  "ReviewFailed",
  "ReviewRejected",
  "StreamReplanned",
];

const HELD = ["PlanningPostponed", "RunPostponed", "DiagnosisPostponed", "ReviewPostponed"];

const WORKS = [
  { purpose: "plan", start: startPlanning, before: [], after: ["implement", "review"], spent: [] },
  { purpose: "implement", start: startStep, before: [], after: ["review"], spent: [] },
  { purpose: "review", start: startStep, before: ["implement"], after: [], spent: [] },
  {
    purpose: "diagnose",
    start: startStepThatFailsOnce,
    before: ["implement"],
    after: ["implement", "review"],
    spent: ["RunFailed"],
  },
] as const;

async function workUntilIdle(work: (typeof WORKS)[number], times: number) {
  const app = testApplication({ policy });
  endSessionsOf(app, work.purpose, times, endingReadFrom(WORDS_OF_INVALID_REQUEST));
  await work.start(app);
  await runUntilIdle(app);
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  const types: string[] = bodies.map(({ type }) => type);
  return { app, bodies, types, asked: app.world.requests.map(({ purpose }) => purpose) };
}

describe.each(WORKS)("a session for `$purpose` that ended on a request that Claude calls invalid", (work) => {
  const { purpose, before, after, spent } = work;

  it("is put off once, with nothing spent and nothing held, and the stream goes on", async () => {
    const { app, bodies, types, asked } = await workUntilIdle(work, 1);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect(asked).toEqual([...before, purpose, purpose, ...after]);
    expect(bodies.filter(({ type }) => type === "RequestCalledInvalid")).toEqual([
      expect.objectContaining({ why: WORDS_OF_INVALID_REQUEST }),
    ]);
    expect(types.filter((type) => SPENT.includes(type))).toEqual(spent);
    expect(types.filter((type) => HELD.includes(type))).toEqual([]);
  });

  it("parks the stream the second time, for a reason that is not its work and with what Claude said", async () => {
    const { app, types, asked } = await workUntilIdle(work, 2);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "vendor_refused_request",
      detail: WORDS_OF_INVALID_REQUEST,
    });
    expect(asked).toEqual([...before, purpose, purpose]);
    expect(types.slice(-2)).toEqual(["RequestCalledInvalid", "StreamParked"]);
    expect(types.filter((type) => SPENT.includes(type))).toEqual(spent);
    expect(types.filter((type) => HELD.includes(type))).toEqual([]);
  });
});

describe("a run that ended on a request that is too long", () => {
  it("spends an attempt of its step, and the next attempt goes on", async () => {
    const app = testApplication({ policy: { ...policy, maxAttemptsPerStep: 2 } });
    endSessionsOf(app, "implement", 1, endingReadFrom("Prompt is too long"));
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const bodies = (await historyOf(app, stream)).map(({ body }) => body);
    expect(bodies.filter(({ type }) => type === "RunFailed")).toEqual([
      expect.objectContaining({
        attempt: 1,
        why: "Claude Code stopped with an error: Prompt is too long",
      }),
    ]);
    expect(bodies.map(({ type }) => type)).not.toContain("RequestCalledInvalid");
    const runs = app.world.requests.filter(({ purpose }) => purpose === "implement");
    expect(runs.map(({ attempt }) => attempt)).toEqual([1, 2]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });
});
