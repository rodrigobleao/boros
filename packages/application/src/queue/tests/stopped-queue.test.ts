import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import { kindsInLogOf } from "../../testing/entry-line.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";
import {
  endStopOfQueue,
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  RUN_OF_BLOG,
  readWhatIsKeptOf,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { spoil } from "../../testing/unreadable.ts";

const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const OTHER_FAMILY = { runtime: "other-family" };

async function leaveGatesOfStepAsked(app: TestApplication): Promise<void> {
  app.world.onRun = async () => {
    await stopQueue(app);
    return DONE;
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function leaveGatesOnTrunkAsked(app: TestApplication): Promise<void> {
  const integrate = app.world.integrate.bind(app.world);
  let orders = 0;
  app.world.integrate = async (project, id, verified) => {
    if (orders++ > 0) return integrate(project, id, verified);
    await stopQueue(app);
    return { kind: "rebased", head: FakeWorld.commit(99) };
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

describe("a stream of a project whose queue is stopped", () => {
  it.each([
    {
      waits: "for a start",
      status: "ready",
      reach: async (app: TestApplication) => {
        await plan(app, stream, oneStep);
        await stopQueue(app);
      },
    },
    {
      waits: "with its run asked by a process that died",
      status: "running",
      reach: async (app: TestApplication) => {
        await leaveRunAskedByDeadProcess(app);
        await stopQueue(app);
      },
    },
    { waits: "with the gates of its step to run", status: "verifying", reach: leaveGatesOfStepAsked },
    {
      waits: "with its gates on top of the trunk",
      status: "reverifying",
      reach: leaveGatesOnTrunkAsked,
    },
  ])(
    "that waits $waits stays as it is, and goes on from there once the stop is over",
    async ({ status, reach }) => {
      const app = testApplication({});
      await reach(app);
      const kept = await readWhatIsKeptOf(app, [stream]);
      const asked = [...app.world.log];
      expect((await statusOf(app, stream)).status).toBe(status);

      const startedAgain: TestApplication = { ...app };
      for (const process of [app, startedAgain]) await runUntilIdle(process);
      expect(await readWhatIsKeptOf(app, [stream])).toEqual(kept);
      expect(app.world.log).toEqual(asked);

      await endStopOfQueue(app);
      await runUntilIdle(app);
      expect((await statusOf(app, stream)).status).toBe("merged");
      expect(app.world.log.slice(0, asked.length)).toEqual(asked);
      expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual([
        "run stream-1 step 0 attempt 1",
      ]);
      expect((await historyOf(app, stream)).slice(0, kept.histories[0]?.length)).toEqual(kept.histories[0]);
    },
  );

  it("is still planned when it has no plan, and waits for its start then", async () => {
    const app = testApplication({});
    await stopQueue(app);
    await open(app, stream);
    await runUntilIdle(app);
    expect(app.world.log.filter((line) => !line.startsWith("map"))).toEqual(["plan stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("ready");

    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is left alone when its log cannot be read, though a run of it is still asked", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    await spoil(app.store, stream);
    await stopQueue(app);
    await runUntilIdle(app);
    expect(app.world.log).toEqual([]);
  });
});

describe("what does not reach the setup or the gates, in a project whose queue is stopped", () => {
  it("goes on from the round of gates under way, with the seal, the checks at the remote, the review, the trunk and the notice", async () => {
    const checks = new ChecksWithTrunkReadApart();
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, review: OTHER_FAMILY },
    });
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks, policy });
    app.world.onChange = () => ({ paths: ["package.json"], lines: 12 });
    const runRound = app.world.runRound.bind(app.world);
    app.world.runRound = async (request) => {
      await stopQueue(app);
      return runRound(request);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await kindsInLogOf(app, stream)).toEqual([
      ...["StreamPlanned", "RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"],
      ...["ChecksAwaited", "GatesPassed", "ChangeAssessed", "ReviewPassed", "StreamMerged", "TrunkPassed"],
    ]);
    expect(app.world.notices).toHaveLength(1);
  });

  it.each([
    { goesOnWith: "replan stream-1", routes: {} },
    { goesOnWith: "diagnose stream-1", routes: { diagnose: OTHER_FAMILY, rescue: OTHER_FAMILY } },
  ])(
    "goes on with $goesOnWith once the round of gates under way refused the step, and no run follows",
    async ({ goesOnWith, routes }) => {
      const policy = PolicySchema.parse({
        ...TEST_POLICY,
        maxAttemptsPerStep: 1,
        gates: { rerunsOnFailure: 0 },
        routes: { ...TEST_POLICY.routes, ...routes },
      });
      const app = testApplication({ policy });
      app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "one test failed" });
      const runRound = app.world.runRound.bind(app.world);
      app.world.runRound = async (request) => {
        await stopQueue(app);
        return runRound(request);
      };
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      expect(app.world.log.at(-1)).toBe(goesOnWith);
      expect(app.world.rounds).toHaveLength(1);
      expect((await statusOf(app, stream)).status).toBe("ready");
    },
  );
});

describe("a stream that was told to stop, in a project whose queue is stopped", () => {
  it("ends though the only place is taken by the run of another project, with no run of its own", async () => {
    const app = withBlogBesideShop(testApplication({ policy: ONE_PLACE }));
    await leaveRunAskedByDeadProcess(app);
    await stopQueue(app);
    const runOfBlog = Promise.withResolvers<typeof DONE>();
    app.world.onRun = () => runOfBlog.promise;
    await planInBlog(app);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked);
    await until(() => app.world.log.includes(RUN_OF_BLOG));

    await tell(app, stream, { type: "CancelStream" });
    expect((await statusOf(app, stream)).status).toBe("stopping");
    raise();
    await until(async () => (await statusOf(app, stream)).status !== "stopping");
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect((await statusOf(app, ofBlog)).status).toBe("running");

    runOfBlog.resolve(DONE);
    await working;
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual([RUN_OF_BLOG]);
  });
});
