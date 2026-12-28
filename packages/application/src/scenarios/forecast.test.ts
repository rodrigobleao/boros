import {
  type MergedStream,
  NO_USAGE,
  type Plan,
  PlanSchema,
  PolicySchema,
  ProjectIdSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { sessionsOf } from "../log/history.ts";
import { readMergedStreams } from "../log/merged-streams.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_PLANNING, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import type { FakeEnding } from "../testing/endings.ts";
import {
  FakeWorld,
  NO_REPLAN_POLICY,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { FORECAST_OF_TEST_POLICY } from "../testing/projects.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";
import { spoil } from "../testing/unreadable.ts";

const named = (name: string) => StreamIdSchema.parse(name);
const earlier = named("earlier");
const threeSteps = PlanSchema.parse([
  ...twoSteps,
  { title: "Add the page", instructions: "Show the books." },
]);
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };
const done: FakeEnding = { kind: "succeeded", summary: "done" };

const ONE_TURN = { ...NO_USAGE, turns: 1 };
const COST_OF_A_SESSION = 10_000;
const ofTheEarlierOne = (costMicroUsd: number) => ({ costMicroUsd, basis: "all_streams", streams: 1 });

async function merge(app: TestApplication, id: StreamId, steps: Plan, costOfASession = COST_OF_A_SESSION) {
  app.world.usage = { ...ONE_TURN, costMicroUsd: costOfASession };
  await plan(app, id, steps);
  await runUntilIdle(app);
  expect((await statusOf(app, id)).status).toBe("merged");
}

async function forecastsOf(app: TestApplication, id: StreamId) {
  return (await historyOf(app, id)).flatMap(({ body }) =>
    body.type === "StreamPlanned" || body.type === "StreamReplanned" ? [body.forecast] : [],
  );
}

function mergedStreamsRead(app: TestApplication): Promise<MergedStream[]> {
  const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };
  return app.store.transaction((tx) => readMergedStreams(tx, origin));
}

describe("the forecast of a stream, from what the merged streams of its project cost", () => {
  it("is the one that five streams of as many steps give, and for other steps the one of all, scaled", async () => {
    const app = testApplication({});
    for (const tens of [3, 1, 5, 2, 4]) await merge(app, named(`merged-${tens}`), oneStep, tens * 10_000);

    await plan(app, stream, oneStep);
    await plan(app, named("longer"), twoSteps);

    expect(await forecastsOf(app, stream)).toEqual([
      { costMicroUsd: 50_000, basis: "like_streams", streams: 5 },
    ]);
    expect(await forecastsOf(app, named("longer"))).toEqual([
      { costMicroUsd: 100_000, basis: "all_streams", streams: 5 },
    ]);
  });

  it("is the budget of the policy for the first stream of a project", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    expect(await forecastsOf(app, stream)).toEqual([FORECAST_OF_TEST_POLICY]);
  });

  it("is recorded too for a stream that boros plans from its intent", async () => {
    const app = testApplication({});
    await merge(app, earlier, oneStep);
    await open(app, stream);
    await runUntilIdle(app);
    expect(await forecastsOf(app, stream)).toEqual([ofTheEarlierOne(COST_OF_A_SESSION)]);
  });

  it("rests on everything that the sessions of a merged stream consumed, whatever they were for", async () => {
    const strongest = { runtime: "fake", model: "strongest" };
    const app = testApplication({
      policy: PolicySchema.parse({
        ...TEST_POLICY,
        maxAttemptsPerStep: 1,
        routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest, review: strongest },
        review: { fromTier: "T0" },
      }),
    });
    app.world.usage = { ...ONE_TURN, costMicroUsd: COST_OF_A_SESSION };
    app.world.onRun = (request) => (request.route.model === "strongest" ? done : gaveUp);
    await open(app, earlier);
    await runUntilIdle(app);

    const plannedRunDiagnosedRunAgainAndReviewed = 5;
    expect((await statusOf(app, earlier)).status).toBe("merged");
    expect(sessionsOf(await historyOf(app, earlier))).toBe(plannedRunDiagnosedRunAgainAndReviewed);
    expect(await mergedStreamsRead(app)).toEqual([
      { steps: 1, costMicroUsd: plannedRunDiagnosedRunAgainAndReviewed * COST_OF_A_SESSION },
    ]);
  });

  it("counts the steps of a merged stream as its plan was when it entered the trunk", async () => {
    const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }) });
    app.world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
    app.world.onReplan = () => ({
      steps: [
        { title: "Add the route", instructions: "Only the route." },
        { title: "Add the handler", instructions: "Only the handler." },
      ],
      assumptions: [],
    });
    await merge(app, earlier, twoSteps);
    const twoRunsThePlanningAgainAndTwoRuns = 5;
    const costMicroUsd = twoRunsThePlanningAgainAndTwoRuns * COST_OF_A_SESSION;
    expect(await mergedStreamsRead(app)).toEqual([{ steps: threeSteps.length, costMicroUsd }]);

    await plan(app, stream, threeSteps);
    expect(await forecastsOf(app, stream)).toEqual([ofTheEarlierOne(costMicroUsd)]);
  });

  it("is, for a new plan of what is left, what was already spent and the forecast of the new steps", async () => {
    const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }) });
    await merge(app, earlier, oneStep);
    app.world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
    app.world.onReplan = () => ({ steps: [...oneStep], assumptions: [] });
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    const twoRunsAndThePlanningAgain = 3 * COST_OF_A_SESSION;
    expect(await forecastsOf(app, stream)).toEqual([
      ofTheEarlierOne(2 * COST_OF_A_SESSION),
      ofTheEarlierOne(twoRunsAndThePlanningAgain + COST_OF_A_SESSION),
    ]);
  });
});

describe("the streams that a forecast leaves out", () => {
  it("are the ones of another project", async () => {
    const app = testApplication({});
    await merge(app, earlier, oneStep);
    const elsewhere = { stream: named("elsewhere"), project: ProjectIdSchema.parse("library") };
    await app.store.transaction(async (tx) => {
      const history = await tx.eventsOf(earlier);
      await tx.append(history.map(({ meta, body }) => ({ meta: { ...meta, ...elsewhere }, body })));
    });

    await plan(app, stream, oneStep);

    expect(await forecastsOf(app, stream)).toEqual([ofTheEarlierOne(COST_OF_A_SESSION)]);
  });

  it("are the ones that were parked or are still at work", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.usage = { ...ONE_TURN, costMicroUsd: COST_OF_A_SESSION };
    app.world.onRun = () => gaveUp;
    await plan(app, named("given-up"), oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, named("given-up"))).status).toBe("parked");
    await plan(app, named("still-ready"), oneStep);

    await plan(app, stream, oneStep);

    expect(await forecastsOf(app, stream)).toEqual([FORECAST_OF_TEST_POLICY]);
  });

  it("are the ones with a session whose consumption is not known", async () => {
    const app = testApplication({});
    await merge(app, earlier, oneStep);
    const costsOfItsRuns = [{ costMicroUsd: 70_000 }, { costMicroUsd: 0, notKnown: true as const }];
    app.world.onRun = () => {
      app.world.usage = { ...ONE_TURN, ...costsOfItsRuns.shift() };
      return done;
    };
    await plan(app, named("half-known"), twoSteps);
    await runUntilIdle(app);
    expect((await statusOf(app, named("half-known"))).status).toBe("merged");

    await plan(app, stream, oneStep);

    expect(await forecastsOf(app, stream)).toEqual([ofTheEarlierOne(COST_OF_A_SESSION)]);
  });

  it("are the ones whose log cannot be read, and such a log stops no planning", async () => {
    const app = testApplication({});
    await merge(app, named("spoiled"), oneStep, 90_000);
    await merge(app, earlier, oneStep);
    await spoil(app.store, named("spoiled"));

    expect(await plan(app, stream, oneStep)).toMatchObject({ kind: "accepted" });

    expect(await forecastsOf(app, stream)).toEqual([ofTheEarlierOne(COST_OF_A_SESSION)]);
  });
});

const CALLS_WITH_A_PLANNING = CALLS_OF_A_PLANNING + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call, with a stream planned in a project with a merged one", () => {
  async function projectWithAMergedStream() {
    const parts = { store: new MemoryStore(), world: new FakeWorld() };
    await merge(testApplication({ ...parts, ids: sequentialIds("earlier") }), earlier, oneStep);
    return parts;
  }

  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication(await projectWithAMergedStream()), async (app) => {
      await open(app, stream);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_PLANNING);
  });

  it.each(everyDeath(CALLS_WITH_A_PLANNING))(
    "at call $atCall, $moment it took effect: the stream has one plan, with the forecast that the merged one gives",
    async (death) => {
      const parts = await projectWithAMergedStream();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await open(dying.app, stream);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(await forecastsOf(survivor, stream)).toEqual([ofTheEarlierOne(COST_OF_A_SESSION)]);
    },
  );
});
