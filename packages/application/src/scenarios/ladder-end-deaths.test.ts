import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, testApplication } from "../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER, requestsAtLadderEnd } from "../testing/ladder-end.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { SMALLER_STEPS } from "../testing/past-limit.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const PATHS_OF_SEALED_STEP_ASKED = 1;
const ANALYST_RUN = 1;
const PLANNER_RUN = 1;
const PARK_TOLD = 1;
const CALLS_BEFORE_THE_QUESTION = CALLS_OF_A_STEP + 2 * CALLS_OF_A_RUN;
const CALLS_UP_TO_THE_ANSWER = CALLS_BEFORE_THE_QUESTION + PATHS_OF_SEALED_STEP_ASKED + ANALYST_RUN;
const CALLS_THAT_GO_ON = CALLS_UP_TO_THE_ANSWER + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_THAT_PLAN_AGAIN =
  CALLS_UP_TO_THE_ANSWER +
  CALLS_OF_LOOKING_FOR_A_GUIDE +
  PLANNER_RUN +
  SMALLER_STEPS.length * CALLS_OF_A_STEP +
  CALLS_FROM_THE_TRUNK_ON;
const CALLS_THAT_STOP = CALLS_UP_TO_THE_ANSWER + PARK_TOLD;
const CALLS_THAT_GO_ON_AFTER_GATES = CALLS_THAT_GO_ON + 2 * CALLS_OF_A_LOCAL_ROUND;

async function projectWhoseAnalystAnswers(answer: string) {
  const parts = { store: new MemoryStore(), world: new FakeWorld(), policy: POLICY_OF_SHORT_LADDER };
  const { world } = parts;
  world.onAnalyze = () => ({ answer, why: "The model is there, and the endpoint is not." });
  world.onReplan = () => ({ steps: SMALLER_STEPS, assumptions: [] });
  world.onRun = ({ step }) => {
    const isAfterAnswer = requestsAtLadderEnd(world).length > 0;
    return step === 0 || isAfterAnswer
      ? { kind: "succeeded", summary: "done" }
      : { kind: "failed", why: "it does not build" };
  };
  await plan(testApplication({ ...parts, ids: sequentialIds("earlier") }), stream, twoSteps);
  return parts;
}

async function projectWhoseGatesRefuseOtherLines() {
  const parts = await projectWhoseAnalystAnswers("go_on");
  const { world } = parts;
  world.onRun = () => ({ kind: "succeeded", summary: "done" });
  world.onGates = () => {
    const { step, attempt } = world.requests.at(-1) ?? {};
    return step === 0 || requestsAtLadderEnd(world).length > 0
      ? { kind: "passed" }
      : { kind: "failed", gate: "tests", detail: `src/books.ts:${attempt} is wrong` };
  };
  return parts;
}

type Parts = Awaited<ReturnType<typeof projectWhoseAnalystAnswers>>;

async function dieAndGoOn(parts: Parts, death: ReturnType<typeof everyDeath>[number]) {
  const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();
  const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
  await stopStrays(survivor);
  await runUntilIdle(survivor);
  const types = (await historyOf(survivor, stream)).map(({ body }) => body.type);
  return { survivor, ofAnalyst: types.filter((type) => type.startsWith("Analyst")) };
}

describe("the process dying at any call, with a stream whose step used every try", () => {
  it.each([
    ["go_on", CALLS_THAT_GO_ON],
    ["replan", CALLS_THAT_PLAN_AGAIN],
    ["stop", CALLS_THAT_STOP],
  ])("dies at every call that the work makes when the analyst answers %s", async (answer, expected) => {
    const parts = await projectWhoseAnalystAnswers(answer);
    expect(await callsIn(testApplication(parts), async (app) => runUntilIdle(app))).toBe(expected);
  });

  it.each(everyDeath(CALLS_THAT_GO_ON))(
    "at call $atCall, $moment it took effect: a new process finishes the stream that goes on, and its analyst is asked once",
    async (death) => {
      const parts = await projectWhoseAnalystAnswers("go_on");
      const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
      expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidGoOnAtLadderEnd"]);
    },
  );

  it.each(everyDeath(CALLS_THAT_PLAN_AGAIN))(
    "at call $atCall, $moment it took effect: a new process finishes the steps of the new plan, and its analyst and its planner are asked once each",
    async (death) => {
      const parts = await projectWhoseAnalystAnswers("replan");
      const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
      expect(parts.world.requests.filter(({ purpose }) => purpose === "replan")).toHaveLength(1);
      expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidReplan"]);
      const planned = (await historyOf(survivor, stream)).map(({ body }) => body);
      expect(planned.filter(({ type }) => type === "StreamReplanned")).toMatchObject([
        { steps: SMALLER_STEPS },
      ]);
      expect(planned.filter(({ type }) => type === "StepSealed")).toMatchObject([
        { step: 0 },
        { step: 1 },
        { step: 2 },
      ]);
    },
  );

  it.each(everyDeath(CALLS_THAT_STOP))(
    "at call $atCall, $moment it took effect: a new process parks the stream that is stopped, once",
    async (death) => {
      const parts = await projectWhoseAnalystAnswers("stop");
      const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
      expect(await statusOf(survivor, stream)).toMatchObject({
        status: "parked",
        reason: "attempts_exhausted",
        detail: "The model is there, and the endpoint is not.",
      });
      expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
      expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidStopAtLadderEnd"]);
    },
  );

  it("right after the analyst answered, with its report lost: a new process asks the same, word for word", async () => {
    const parts = await projectWhoseAnalystAnswers("stop");
    parts.world.remembers = false;
    await dieAndGoOn(parts, { atCall: CALLS_UP_TO_THE_ANSWER, moment: "after" });
    const [first, second, ...others] = requestsAtLadderEnd(parts.world);
    expect(first).toBeDefined();
    expect(second).toEqual(first);
    expect(others).toEqual([]);
  });
});

describe("the process dying at any call, with a stream whose gates refused other lines each round", () => {
  it("dies at every call that the work makes when the analyst says go on: none is left out", async () => {
    const parts = await projectWhoseGatesRefuseOtherLines();
    const calls = await callsIn(testApplication(parts), async (app) => runUntilIdle(app));
    expect(calls).toBe(CALLS_THAT_GO_ON_AFTER_GATES);
  });

  it.each(everyDeath(CALLS_THAT_GO_ON_AFTER_GATES))(
    "at call $atCall, $moment it took effect: a new process finishes the stream that goes on, after one question and one answer",
    async (death) => {
      const parts = await projectWhoseGatesRefuseOtherLines();
      const { survivor, ofAnalyst } = await dieAndGoOn(parts, death);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(requestsAtLadderEnd(parts.world)).toHaveLength(1);
      expect(ofAnalyst).toEqual(["AnalystAskedAtLadderEnd", "AnalystSaidGoOnAtLadderEnd"]);
      const refused = (await historyOf(survivor, stream)).filter(({ body }) => body.type === "GatesFailed");
      expect(refused.map(({ body }) => body)).toMatchObject([
        { detail: "src/books.ts:1 is wrong" },
        { detail: "src/books.ts:2 is wrong" },
      ]);
    },
  );
});
