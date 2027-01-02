import { type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../../log/history.ts";
import type { StoredEvent } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { type FakeEnding, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER, requestsAtLadderEnd } from "../../testing/ladder-end.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps, until } from "../../testing/requests.ts";
import { reportOf } from "../report.ts";

const RESCUER = { runtime: "fake", model: "the-strongest" };
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };
const GO_ON = { answer: "go_on", why: "Each round was refused on another line." };
const REPLAN = { answer: "replan", why: "The step asks for two things at once." };
const STOP = { answer: "stop", why: "The shop keeps no price to export." };
const NO_PLAN = { kind: "failed", why: "the planner crashed" };
const NEW_PLAN = { steps: [{ title: "Add the shelf", instructions: "Only the shelf." }], assumptions: [] };
const NO_ANALYST = { kind: "failed", why: "the analyst crashed" };
const WRITTEN_ONLY_FOR_THE_QUESTION: ReadonlySet<StoredEvent["body"]["type"]> = new Set([
  "AnalystAskedAtLadderEnd",
  "AnalystSaidStopAtLadderEnd",
  "AnalystFailed",
]);
const NO_RUNG = { reached: 0, solved: 0 };

function ladderOfOneAttempt(rest: object = {}, routes: object = {}): Policy {
  return PolicySchema.parse({
    ...POLICY_OF_SHORT_LADDER,
    maxAttemptsPerStep: 1,
    ...rest,
    routes: { ...POLICY_OF_SHORT_LADDER.routes, ...routes },
  });
}

type LifeOfStream = {
  readonly policy: Policy;
  readonly answers: unknown[];
  readonly runsOfSecondStep: ("fails" | "passes")[];
  readonly plans?: unknown[];
  readonly clashes?: number;
};

async function streamPlanned({ policy, answers, runsOfSecondStep, plans = [], clashes = 0 }: LifeOfStream) {
  const app = testApplication({ policy });
  let clashesLeft = clashes;
  let rounds = 0;
  app.world.onRun = () => DONE;
  app.world.onGates = () => {
    rounds += 1;
    return rounds === 1 || runsOfSecondStep.shift() === "passes"
      ? { kind: "passed" }
      : { kind: "failed", gate: "tests", detail: `src/a.ts:${rounds} is wrong` };
  };
  app.world.onIntegrate = () => (clashesLeft-- > 0 ? { kind: "conflict" } : undefined);
  app.world.onAnalyze = () => answers.shift();
  app.world.onReplan = () => plans.shift();
  await plan(app, stream, twoSteps);
  return app;
}

async function streamWorkedOn(life: LifeOfStream) {
  const app = await streamPlanned(life);
  await runUntilIdle(app);
  return app;
}

async function takeUpUntilMerged(app: TestApplication): Promise<readonly StoredEvent[]> {
  await tell(app, stream, { type: "ResumeStream" });
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return historyOf(app, stream);
}

function asWrittenBeforeTheQuestion(history: readonly StoredEvent[]): StoredEvent[] {
  return history.filter(({ body }) => !WRITTEN_ONLY_FOR_THE_QUESTION.has(body.type));
}

async function reportAfter(life: LifeOfStream) {
  const app = await streamWorkedOn(life);
  expect((await statusOf(app, stream)).status).toBe("merged");
  expect([life.answers, life.runsOfSecondStep, life.plans ?? []]).toEqual([[], [], []]);
  return reportOf([await historyOf(app, stream)]);
}

describe("the report of the ladder, for a step that its analyst let go on at the end of it", () => {
  it("counts the step for its own attempts when they finish it, and not for the rescue that did not", async () => {
    const policy = ladderOfOneAttempt({}, { rescue: RESCUER });
    const report = await reportAfter({
      policy,
      answers: [GO_ON],
      runsOfSecondStep: ["fails", "fails", "passes"],
    });
    expect(report.ladder).toMatchObject({
      attempts: { reached: 2, solved: 2 },
      rescue: { reached: 1, solved: 0 },
      replan: NO_RUNG,
    });
    expect(report).toMatchObject({ steps: 2, stepsAtFirstRun: 1 });
  });

  it("counts it for the rescue when it climbs there again and the rescue finishes it", async () => {
    const policy = ladderOfOneAttempt({}, { rescue: RESCUER });
    const report = await reportAfter({
      policy,
      answers: [GO_ON],
      runsOfSecondStep: ["fails", "fails", "fails", "passes"],
    });
    expect(report.ladder).toMatchObject({
      attempts: { reached: 2, solved: 1 },
      rescue: { reached: 1, solved: 1 },
    });
  });

  it("does not count as finished at its first run a step that had no rung and was tried anew", async () => {
    const policy = ladderOfOneAttempt();
    const report = await reportAfter({ policy, answers: [GO_ON], runsOfSecondStep: ["fails", "passes"] });
    expect(report).toMatchObject({ steps: 2, stepsAtFirstRun: 1 });
    expect(report.ladder.attempts).toEqual({ reached: 2, solved: 2 });
  });

  it("counts a new plan of the ladder that never came as one that was not carried out", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const life = { policy, answers: [GO_ON], runsOfSecondStep: ["fails", "passes"] } satisfies LifeOfStream;
    const report = await reportAfter({ ...life, plans: [NO_PLAN] });
    expect(report.ladder).toMatchObject({
      attempts: { reached: 2, solved: 2 },
      replan: { reached: 1, solved: 0 },
    });
  });

  it("counts as carried out a new plan of the ladder whose step was let go on and then finished", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const life = {
      policy,
      answers: [GO_ON],
      runsOfSecondStep: ["fails", "fails", "passes"],
    } satisfies LifeOfStream;
    const report = await reportAfter({ ...life, plans: [NEW_PLAN] });
    expect(report.ladder).toMatchObject({
      attempts: { reached: 3, solved: 2 },
      replan: { reached: 1, solved: 1 },
    });
  });

  it("counts apart the new plan that never came and the one that came once the step was let go on", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const life = {
      policy,
      answers: [GO_ON],
      runsOfSecondStep: ["fails", "fails", "passes"],
    } satisfies LifeOfStream;
    const report = await reportAfter({ ...life, plans: [NO_PLAN, NEW_PLAN] });
    expect(report.ladder.replan).toEqual({ reached: 2, solved: 1 });
  });

  it("counts once, as one that did not come, a new plan after which the ladder ended twice", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const life = {
      policy,
      answers: [GO_ON, GO_ON],
      runsOfSecondStep: ["fails", "passes", "passes"],
    } satisfies LifeOfStream;
    const report = await reportAfter({ ...life, plans: [NO_PLAN], clashes: 1 });
    expect(report.ladder.replan).toEqual({ reached: 1, solved: 0 });
  });
});

describe("the report of the ladder, for a step that its analyst did not let go on", () => {
  it("counts no rung for the new plan that the analyst asked for, nor for the one of the ladder that never came", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const life = { policy, answers: [REPLAN], runsOfSecondStep: ["fails", "passes"] } satisfies LifeOfStream;
    const report = await reportAfter({ ...life, plans: [NO_PLAN, NEW_PLAN] });
    expect(report.ladder).toMatchObject({
      attempts: { reached: 3, solved: 2 },
      replan: { reached: 1, solved: 0 },
    });
    expect(report).toMatchObject({ steps: 2, stepsAtFirstRun: 2 });
  });

  it("counts a new plan that never came as not carried out also when the question after it was cut short and asked again", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const app = await streamPlanned({
      policy,
      answers: [new Promise<never>(() => {}), GO_ON],
      runsOfSecondStep: ["fails", "passes"],
      plans: [NO_PLAN],
    });
    const working = runUntilIdle(app);
    await until(() => requestsAtLadderEnd(app.world).length === 1);
    await tell(app, stream, { type: "CancelStream" });
    await working;
    const history = await takeUpUntilMerged(app);
    expect(reportOf([history]).ladder.replan).toEqual({ reached: 1, solved: 0 });
  });
});

describe("the report of the ladder, for a step that was parked at the end of it and taken up by a person", () => {
  it.each([
    ["its analyst said stop", STOP],
    ["no analyst could be had", NO_ANALYST],
  ])(
    "counts it, and each new plan that was asked for, as in a log from before the question, when %s",
    async (_why, answer) => {
      const policy = ladderOfOneAttempt({ replan: { times: 1 } }, { rescue: RESCUER });
      const app = await streamWorkedOn({
        policy,
        answers: [answer],
        runsOfSecondStep: ["fails", "fails", "passes"],
        plans: [NO_PLAN],
      });
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
      const history = await takeUpUntilMerged(app);
      const older = asWrittenBeforeTheQuestion(history);
      expect([stateOf(older).status, history.length - older.length]).toEqual(["merged", 2]);
      const counted = {
        steps: 2,
        stepsAtFirstRun: 1,
        ladder: {
          attempts: { reached: 2, solved: 1 },
          rescue: { reached: 1, solved: 1 },
          replan: { reached: 1, solved: 1 },
        },
      };
      expect(reportOf([older])).toMatchObject(counted);
      expect(reportOf([history])).toMatchObject(counted);
    },
  );

  it("goes on counting its new plan as carried out when an analyst lets its change go on later", async () => {
    const policy = ladderOfOneAttempt({ replan: { times: 1 } });
    const app = await streamWorkedOn({
      policy,
      answers: [STOP, GO_ON],
      runsOfSecondStep: ["fails", "passes", "passes"],
      plans: [NO_PLAN],
      clashes: 1,
    });
    const history = await takeUpUntilMerged(app);
    expect(history.filter(({ body }) => body.type === "AnalystSaidGoOnAtLadderEnd")).toHaveLength(1);
    expect(reportOf([history]).ladder.replan).toEqual({ reached: 1, solved: 1 });
  });
});
