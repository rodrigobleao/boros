import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { type FakeEnding, FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER, requestsAtLadderEnd } from "../testing/ladder-end.ts";
import { PAST_LIMIT, SMALLER_STEPS } from "../testing/past-limit.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const WHY_ON = "The model is there, and only the endpoint is left.";
const WHY_REPLAN = "The step asks for two things at once.";
const WHY_STOP = "The endpoint needs a key that only a person has.";
const GO_ON = { answer: "go_on", why: WHY_ON };
const REPLAN = { answer: "replan", why: WHY_REPLAN };
const STOP = { answer: "stop", why: WHY_STOP };
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };
const GAVE_UP: FakeEnding = { kind: "failed", why: "it does not build" };
const NEW_PLAN = { steps: SMALLER_STEPS, assumptions: [] };
const NO_DIAGNOSIS = { kind: "failed", why: "the diagnosis crashed" };
const NO_PLAN = { kind: "failed", why: "the planner crashed" };
const POLICY_WITH_ONE_REPLAN = PolicySchema.parse({ ...POLICY_OF_SHORT_LADDER, replan: { times: 1 } });
const POLICY_WITH_DIAGNOSIS = PolicySchema.parse({
  ...POLICY_OF_SHORT_LADDER,
  routes: { ...POLICY_OF_SHORT_LADDER.routes, diagnose: { runtime: "fake", model: "strongest" } },
});
const REFUSED_LAST = { kind: "gate_failed", gate: "tests", detail: "src/books.ts:2 is wrong" };

const ENDS = [
  {
    end: "whose runs gave up",
    policy: POLICY_OF_SHORT_LADDER,
    ending: GAVE_UP,
    plansOfLadder: [],
    feedback: { kind: "run_failed", why: "it does not build" },
    beforeQuestion: "RunFailed",
    wordsOfToday: "it does not build",
  },
  {
    end: "whose run passed its time limit",
    policy: POLICY_OF_SHORT_LADDER,
    ending: PAST_LIMIT,
    plansOfLadder: [],
    feedback: { kind: "past_limit", why: PAST_LIMIT.why },
    beforeQuestion: "RunPastLimit",
    wordsOfToday: PAST_LIMIT.why,
  },
  {
    end: "whose runs gave up and whose new plan did not come",
    policy: POLICY_WITH_ONE_REPLAN,
    ending: GAVE_UP,
    plansOfLadder: [NO_PLAN],
    feedback: { kind: "run_failed", why: "it does not build" },
    beforeQuestion: "ReplanningFailed",
    wordsOfToday: "A new plan of what was left was asked for, and none came. it does not build",
  },
  {
    end: "whose gates refused other lines each round",
    policy: POLICY_OF_SHORT_LADDER,
    ending: DONE,
    plansOfLadder: [],
    feedback: REFUSED_LAST,
    beforeQuestion: "GatesFailed",
    wordsOfToday: "The gate tests failed.",
  },
  {
    end: "whose gates refused it and whose diagnosis did not come",
    policy: POLICY_WITH_DIAGNOSIS,
    ending: DONE,
    plansOfLadder: [],
    feedback: REFUSED_LAST,
    beforeQuestion: "DiagnosisFailed",
    wordsOfToday: "The gate tests failed.",
  },
  {
    end: "whose gates refused it and whose new plan did not come",
    policy: POLICY_WITH_ONE_REPLAN,
    ending: DONE,
    plansOfLadder: [NO_PLAN],
    feedback: REFUSED_LAST,
    beforeQuestion: "ReplanningFailed",
    wordsOfToday: "A new plan of what was left was asked for, and none came. The gate tests failed.",
  },
];

type End = (typeof ENDS)[number];

async function workUntilIdle({ policy, ending, plansOfLadder }: End, answer: unknown) {
  const world = new FakeWorld();
  const plans: unknown[] = [...plansOfLadder];
  const isToPass = (step: number) => step === 0 || requestsAtLadderEnd(world).length > 0;
  world.onRun = ({ step }) => (isToPass(step) ? DONE : ending);
  world.onGates = () => {
    const { step = 0, attempt } = world.requests.findLast(({ purpose }) => purpose === "implement") ?? {};
    if (isToPass(step)) return { kind: "passed" };
    return { kind: "failed", gate: "tests", detail: `src/books.ts:${attempt} is wrong` };
  };
  world.onDiagnose = () => NO_DIAGNOSIS;
  world.onAnalyze = () => answer;
  world.onReplan = () => plans.shift() ?? NEW_PLAN;
  const app = testApplication({ world, policy });
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return app;
}

async function readEventsAroundQuestion(app: TestApplication) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  const asked = bodies.findIndex(({ type }) => type === "AnalystAskedAtLadderEnd");
  return { before: bodies[asked - 1], fromQuestionOn: bodies.slice(asked) };
}

function listRunsAfterAnswer({ world }: TestApplication) {
  const asked = world.requests.findIndex(({ purpose }) => purpose === "analyze");
  return world.requests.slice(asked + 1).filter(({ purpose }) => purpose === "implement");
}

describe.each(ENDS)("a step $end, with no rung left", (end) => {
  it("gets its attempts anew when its analyst says to go on, and the stream merges", async () => {
    const app = await workUntilIdle(end, GO_ON);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const { before, fromQuestionOn } = await readEventsAroundQuestion(app);
    expect(before?.type).toBe(end.beforeQuestion);
    const [question, answer, ...others] = fromQuestionOn;
    expect(question).toMatchObject({ type: "AnalystAskedAtLadderEnd", step: 1, feedback: end.feedback });
    expect(answer).toMatchObject({ type: "AnalystSaidGoOnAtLadderEnd", why: WHY_ON });
    expect(others.map(({ type }) => type)).not.toContain("StreamParked");
    expect(requestsAtLadderEnd(app.world)).toHaveLength(1);
    expect(listRunsAfterAnswer(app)).toMatchObject([
      { step: 1, attempt: 1, instructions: twoSteps[1]?.instructions },
    ]);
  });

  it("gives way to the steps of a new plan when its analyst asks for one, and the stream merges", async () => {
    const app = await workUntilIdle(end, REPLAN);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const { fromQuestionOn } = await readEventsAroundQuestion(app);
    expect(fromQuestionOn.slice(0, 4).map(({ type }) => type)).toEqual([
      "AnalystAskedAtLadderEnd",
      "AnalystSaidReplan",
      "ReplanningStarted",
      "StreamReplanned",
    ]);
    const askedOfPlanner = app.world.requests.filter(({ purpose }) => purpose === "replan");
    expect(askedOfPlanner).toHaveLength(end.plansOfLadder.length + 1);
    expect(askedOfPlanner.at(-1)?.brief.opening).toContain(WHY_REPLAN);
    expect(listRunsAfterAnswer(app)).toMatchObject(
      SMALLER_STEPS.map(({ instructions }, index) => ({ step: index + 1, attempt: 1, instructions })),
    );
  });

  it("parks the stream with the sentence of its analyst when that says stop, until a person resumes it", async () => {
    const app = await workUntilIdle(end, STOP);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: WHY_STOP,
    });
    const { fromQuestionOn } = await readEventsAroundQuestion(app);
    expect(fromQuestionOn.map(({ type }) => type)).toEqual([
      "AnalystAskedAtLadderEnd",
      "AnalystSaidStopAtLadderEnd",
      "StreamParked",
    ]);
    expect(listRunsAfterAnswer(app)).toEqual([]);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "attempts_exhausted" }]);
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("parks the stream with the words of today when no analyst is to be had", async () => {
    const app = await workUntilIdle(end, { kind: "failed", why: "the analyst crashed" });
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: end.wordsOfToday,
    });
  });
});
