import { describe, expect, it } from "vitest";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, type Death, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { runUntilIdle } from "../run.ts";

const TRUNK_WHEN_THE_STREAM_STARTED = "0000000000000000000000000000000000000001";
const TRUNK_THAT_MOVED_DURING_THE_RUN = "0000000000000000000000000000000000000002";

const CALL_THAT_STARTS_THE_RUN = 2;
const CALLS = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

const done = { kind: "succeeded", summary: "done" } as const;
const gaveUp = { kind: "failed", why: "The agent gave up." } as const;

function worldWhoseTrunkMoved(): FakeWorld {
  const world = new FakeWorld();
  world.memory.repository.land("README.md", "A shop.\n");
  return world;
}

function moveTrunkDuringTheFirstRun(world: FakeWorld, path: string): void {
  world.onRun = () => {
    if (world.requests.length === 1) world.memory.repository.land(path, "from elsewhere\n");
    return done;
  };
}

async function endsOfRuns(app: TestApplication) {
  const events = (await historyOf(app, stream)).map((event) => event.body);
  return events.flatMap((event) =>
    event.type === "RunSucceeded" || event.type === "RunFailed"
      ? [{ type: event.type, step: event.step, attempt: event.attempt, base: event.base }]
      : [],
  );
}

async function kindsInTheLog(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).map((event) => event.body.type);
}

async function dieAndStartAgain(world: FakeWorld, death: Death): Promise<TestApplication> {
  const store = new MemoryStore();
  const dying = mortal(testApplication({ store, world, ids: sequentialIds("first") }), death);
  await plan(dying.app, stream, oneStep);
  await Promise.race([runUntilIdle(dying.app), dying.died]);
  await dying.atRest();
  return testApplication({ store, world, ids: sequentialIds("second") });
}

describe("the end of a run in the log", () => {
  it("names the trunk that the stream started from at each step, also once the trunk moved", async () => {
    const app = testApplication({ world: worldWhoseTrunkMoved() });
    moveTrunkDuringTheFirstRun(app.world, "notes.txt");
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(await endsOfRuns(app)).toEqual([
      { type: "RunSucceeded", step: 0, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
      { type: "RunSucceeded", step: 1, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("names it for a run that failed as for the one that did the step after it", async () => {
    const app = testApplication({ world: worldWhoseTrunkMoved() });
    app.world.onRun = (request) => (request.attempt === 1 ? gaveUp : done);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await endsOfRuns(app)).toEqual([
      { type: "RunFailed", step: 0, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
      { type: "RunSucceeded", step: 0, attempt: 2, base: TRUNK_WHEN_THE_STREAM_STARTED },
    ]);
  });

  it("names the trunk that the work was put on for a run that answers a conflict", async () => {
    const app = testApplication({ world: worldWhoseTrunkMoved() });
    moveTrunkDuringTheFirstRun(app.world, `src/${stream}.ts`);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.opened).toEqual([`prepare ${stream}`, `replant ${stream}`]);
    expect(await endsOfRuns(app)).toEqual([
      { type: "RunSucceeded", step: 0, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
      { type: "RunSucceeded", step: 0, attempt: 2, base: TRUNK_THAT_MOVED_DURING_THE_RUN },
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("names it for a run found again after a crash, whose workspace nobody opened again", async () => {
    const world = worldWhoseTrunkMoved();
    moveTrunkDuringTheFirstRun(world, "notes.txt");
    const survivor = await dieAndStartAgain(world, { atCall: CALL_THAT_STARTS_THE_RUN, moment: "after" });
    expect(await endsOfRuns(survivor)).toEqual([]);
    await runUntilIdle(survivor);

    expect(world.requests).toHaveLength(1);
    expect(world.opened).toEqual([`prepare ${stream}`]);
    expect(await endsOfRuns(survivor)).toEqual([
      { type: "RunSucceeded", step: 0, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
    ]);
  });
});

describe("the process dying at any call, with a run that says the trunk under its workspace", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication({}), async (app) => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the log says what the log of a stream that lived says",
    async (death) => {
      const lived = testApplication({ world: worldWhoseTrunkMoved() });
      await plan(lived, stream, oneStep);
      await runUntilIdle(lived);
      const world = worldWhoseTrunkMoved();
      const survivor = await dieAndStartAgain(world, death);
      await runUntilIdle(survivor);

      expect(await kindsInTheLog(survivor)).toEqual(await kindsInTheLog(lived));
      expect(await endsOfRuns(survivor)).toEqual([
        { type: "RunSucceeded", step: 0, attempt: 1, base: TRUNK_WHEN_THE_STREAM_STARTED },
      ]);
      const neverReadWithoutChecks = { kind: "asked", reading: 1 };
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: neverReadWithoutChecks,
      });
      expect(world.requests).toHaveLength(1);
    },
  );
});
