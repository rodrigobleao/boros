import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  costOfNextRun,
  failFirstRunPastForecast,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
  sealStepsPastForecast,
} from "../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const ANALYST_RUN = 1;
const PATHS_OF_SEALED_STEP_ASKED = 1;
const PLANNER_RUN = 1;
const PARK_TOLD = 1;
const CALLS_UP_TO_AN_END = CALLS_OF_A_RUN + ANALYST_RUN + PARK_TOLD;
const CALLS =
  CALLS_OF_A_STEP + PATHS_OF_SEALED_STEP_ASKED + ANALYST_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_OF_A_NEW_PLAN = CALLS_OF_LOOKING_FOR_A_GUIDE + PLANNER_RUN;
const CALLS_WITH_A_NEW_PLAN =
  CALLS_OF_A_RUN + ANALYST_RUN + CALLS_OF_A_NEW_PLAN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

async function projectWithStreamThatPassesForecast(passForecast = failFirstRunPastForecast, steps = oneStep) {
  const parts = { store: new MemoryStore(), world: new FakeWorld(), policy: POLICY_WITH_ANALYST };
  const earlier = testApplication({ ...parts, ids: sequentialIds("earlier") });
  await mergeStreamThatGivesForecast(earlier);
  passForecast(parts.world);
  await plan(earlier, stream, steps);
  return parts;
}

const projectThatGoesOn = () => projectWithStreamThatPassesForecast(sealStepsPastForecast, twoSteps);

describe("the process dying at any call, with a stream that passes its forecast", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const parts = await projectThatGoesOn();
    const calls = await callsIn(testApplication(parts), async (app) => {
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS);
    expect(requestsToAnalyst(parts.world)).toHaveLength(1);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, and its analyst is asked once",
    async (death) => {
      const parts = await projectThatGoesOn();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await stopStrays(survivor);
      await runUntilIdle(survivor);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(requestsToAnalyst(parts.world)).toHaveLength(1);
      const analyst = (await historyOf(survivor, stream))
        .map(({ body }) => body.type)
        .filter((type) => type.startsWith("Analyst"));
      expect(analyst).toEqual(["AnalystAsked", "AnalystSaidGoOn"]);
    },
  );
});

describe("the process dying at any call, with a stream that its analyst ends", () => {
  const projectWhoseAnalystEndsStream = async () => {
    const parts = await projectWithStreamThatPassesForecast();
    parts.world.onAnalyze = () => ({ answer: "end", why: "The shop keeps no price to export." });
    return parts;
  };

  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication(await projectWhoseAnalystEndsStream()), async (app) => {
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_UP_TO_AN_END);
  });

  it.each(everyDeath(CALLS_UP_TO_AN_END))(
    "at call $atCall, $moment it took effect: a new process parks the stream, which is ended once and never run again",
    async (death) => {
      const parts = await projectWhoseAnalystEndsStream();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await stopStrays(survivor);
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toMatchObject({
        status: "parked",
        reason: "ended_by_analyst",
      });
      expect(requestsToAnalyst(parts.world)).toHaveLength(1);
      const types = (await historyOf(survivor, stream)).map(({ body }) => body.type);
      expect(types.slice(types.indexOf("AnalystAsked"))).toEqual([
        "AnalystAsked",
        "AnalystSaidEnd",
        "StreamParked",
      ]);
    },
  );
});

describe("the process dying at any call, with a stream whose analyst asks for a new plan of the rest", () => {
  const projectWhoseAnalystAsksForPlan = async () => {
    const parts = await projectWithStreamThatPassesForecast();
    parts.world.onAnalyze = () => ({ answer: "replan", why: "The page and its search are one change." });
    parts.world.onReplan = () => ({
      steps: [{ title: "Add both", instructions: "Create both at once." }],
      assumptions: [],
    });
    parts.world.onRun = ({ instructions }) => {
      costOfNextRun(parts.world, COST_OF_RUN_PAST_FORECAST_MICRO_USD);
      if (instructions !== "Create both at once.") return { kind: "failed", why: "it does not build" };
      costOfNextRun(parts.world, 1);
      return { kind: "succeeded", summary: "done" };
    };
    return parts;
  };

  it("dies at every call that the work makes: none is left out", async () => {
    const parts = await projectWhoseAnalystAsksForPlan();
    const calls = await callsIn(testApplication(parts), async (app) => {
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_NEW_PLAN);
  });

  it.each(everyDeath(CALLS_WITH_A_NEW_PLAN))(
    "at call $atCall, $moment it took effect: a new process finishes the new steps, and the analyst and the planner are asked once",
    async (death) => {
      const parts = await projectWhoseAnalystAsksForPlan();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await stopStrays(survivor);
      await runUntilIdle(survivor);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      const asked = parts.world.requests.map(({ purpose }) => purpose);
      expect(asked.filter((purpose) => purpose === "analyze" || purpose === "replan")).toEqual([
        "analyze",
        "replan",
      ]);
      const types = (await historyOf(survivor, stream)).map(({ body }) => body.type);
      expect(types.slice(types.indexOf("AnalystAsked"), types.lastIndexOf("RunStarted"))).toEqual([
        "AnalystAsked",
        "AnalystSaidReplan",
        "ReplanningStarted",
        "StreamReplanned",
      ]);
    },
  );
});
