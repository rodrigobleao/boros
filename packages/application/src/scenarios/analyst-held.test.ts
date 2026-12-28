import { InstantSchema, MS_PER_MINUTE, NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { sessionsInPlace } from "../log/history.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { GO_ON } from "../testing/analysis.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  ANALYST_ROUTE,
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
  sealStepsPastForecast,
} from "../testing/past-forecast.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const SPARE = { runtime: "fake", model: "the-spare" };
const WRITER = { runtime: "fake", model: "the-writer" };
const HELD_MINUTES = 30;

const POLICY = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  routes: { ...POLICY_WITH_ANALYST.routes, diagnose: { ...ANALYST_ROUTE, whileHeld: SPARE } },
});

const refusedFor = (model: string) =>
  ({
    kind: "postponed",
    why: "You've hit your limit",
    until: InstantSchema.parse(handClock().now() + HELD_MINUTES * MS_PER_MINUTE),
    model,
  }) as const;

async function projectWhoseAnalystIsHeld() {
  const parts = { store: new MemoryStore(), world: new FakeWorld(), policy: POLICY, clock: handClock() };
  const earlier = testApplication({ ...parts, ids: sequentialIds("earlier") });
  await mergeStreamThatGivesForecast(earlier);
  parts.world.onAnalyze = ({ route }) =>
    route.model === ANALYST_ROUTE.model ? refusedFor(ANALYST_ROUTE.model) : GO_ON;
  sealStepsPastForecast(parts.world);
  await plan(earlier, stream, twoSteps);
  return parts;
}

const modelsAskedToAnalyze = (world: FakeWorld) => requestsToAnalyst(world).map(({ route }) => route.model);

const BOTH_ROUTES_OF_ANALYST = 2;
const PATHS_OF_SEALED_STEP_ASKED = 1;
const CALLS =
  CALLS_OF_A_STEP +
  BOTH_ROUTES_OF_ANALYST * (PATHS_OF_SEALED_STEP_ASKED + 1) +
  CALLS_OF_A_STEP +
  CALLS_FROM_THE_TRUNK_ON;

describe("an analyst whose model is held, and whose role names a route to use meanwhile", () => {
  it("goes there without waiting, and the stream reaches the trunk before the model takes work again", async () => {
    const parts = await projectWhoseAnalystIsHeld();
    const app = testApplication(parts);
    const calls = await callsIn(app, async (counted) => {
      await runUntilIdle(counted);
    });
    expect(calls).toBe(CALLS);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(modelsAskedToAnalyze(parts.world)).toEqual([ANALYST_ROUTE.model, SPARE.model]);
    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body).filter((body) => "movesTo" in body)).toMatchObject([
      {
        type: "AnalystPostponed",
        model: ANALYST_ROUTE.model,
        movesTo: { route: SPARE, standsInFor: ANALYST_ROUTE },
      },
    ]);
    expect(sessionsInPlace(history)).toBe(1);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, and asks each route once",
    async (death) => {
      const parts = await projectWhoseAnalystIsHeld();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await stopStrays(survivor);
      await runUntilIdle(survivor);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(modelsAskedToAnalyze(parts.world)).toEqual([ANALYST_ROUTE.model, SPARE.model]);
    },
  );
});

describe("a stream past its forecast whose run was put off", () => {
  it("has its analyst asked while the model of the run is held, and its run only once that hold ends", async () => {
    const clock = handClock();
    const world = new FakeWorld();
    const policy = PolicySchema.parse({
      ...POLICY_WITH_ANALYST,
      routes: { ...POLICY_WITH_ANALYST.routes, implement: WRITER },
    });
    const app = testApplication({ policy, clock, world });
    await mergeStreamThatGivesForecast(app);
    const refusal = refusedFor(WRITER.model);
    world.onAnalyze = () => GO_ON;
    world.onRun = ({ step }) => {
      world.usage = { ...NO_USAGE, turns: 1, costMicroUsd: COST_OF_RUN_PAST_FORECAST_MICRO_USD };
      return step === 1 && clock.now() < refusal.until ? refusal : { kind: "succeeded", summary: "done" };
    };
    world.log.length = 0;
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);
    const beforeTheHoldEnds = [
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "analyze stream-1",
      "run stream-1 step 1 attempt 1",
    ];
    expect(world.log).toEqual(beforeTheHoldEnds);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      hold: { model: WRITER.model, until: refusal.until },
      forecast: { basis: "analyst" },
    });
    expect(await nextWake(app)).toBe(refusal.until);

    clock.advance(HELD_MINUTES * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(world.log.slice(0, 6)).toEqual([...beforeTheHoldEnds, "run stream-1 step 1 attempt 1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
