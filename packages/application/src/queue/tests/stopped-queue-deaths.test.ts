import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { entriesInOrder, kindsInLogOf } from "../../testing/entry-line.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import {
  endStopOfQueue,
  ofBlog,
  planInBlog,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";

const CALLS_WHILE_STOPPED = CALLS_OF_A_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_OF_A_STEP_THAT_RAN = CALLS_OF_A_STEP - CALLS_OF_A_RUN;
const REBASED = 1;
const CALLS_ONCE_OVER = CALLS_OF_A_STEP_THAT_RAN + REBASED + CALLS_OF_A_LOCAL_ROUND + CALLS_FROM_THE_TRUNK_ON;

const KINDS_UP_TO_THE_TRUNK =
  "StreamPlanned RunStarted RunSucceeded GatesPassed StepSealed ChangeAssessed".split(" ");
const KINDS_OF_ONE_ON_TOP_OF_THE_TRUNK = [...KINDS_UP_TO_THE_TRUNK, "StreamMerged"];
const KINDS_OF_ONE_PUT_ON_TOP_OF_THE_TRUNK = [
  ...KINDS_UP_TO_THE_TRUNK,
  "StreamRebased",
  "GatesPassed",
  "StreamMerged",
];

function worldWhoseFirstRunStopsQueue(store: MemoryStore): FakeWorld {
  const world = new FakeWorld();
  world.onRun = async ({ workspace }) => {
    if (workspace.stream === stream) await stopQueue({ store });
    return DONE;
  };
  return world;
}

async function workWhileStopped(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await planInBlog(app);
  await runUntilIdle(app);
}

describe("the process dying at any call while the queue of a project is stopped", () => {
  it("dies at every call that the work makes, before the stop is over and after: none is left out", async () => {
    const store = new MemoryStore();
    const world = worldWhoseFirstRunStopsQueue(store);
    const app = withBlogBesideShop(testApplication({ store, world }));
    expect(await callsIn(app, workWhileStopped)).toBe(CALLS_WHILE_STOPPED);
    await endStopOfQueue(app);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_ONCE_OVER);
  });

  it.each(everyDeath(CALLS_WHILE_STOPPED + CALLS_ONCE_OVER))(
    "at call $atCall, $moment it took effect: a new process holds the same, and ends as one that lived",
    async (death) => {
      const store = new MemoryStore();
      const world = worldWhoseFirstRunStopsQueue(store);
      const beside = (ids: string) =>
        withBlogBesideShop(testApplication({ store, world, ids: sequentialIds(ids) }));
      const isStopped = { still: true };
      const dying = mortal(beside("first"), death);
      const work = async () => {
        await workWhileStopped(dying.app);
        isStopped.still = false;
        await endStopOfQueue(dying.app);
        await runUntilIdle(dying.app);
      };
      await Promise.race([work(), dying.died]);
      await dying.atRest();

      const survivor = beside("second");
      if (isStopped.still) {
        await stopQueue(survivor);
        await runUntilIdle(survivor);
        expect((await statusOf(survivor, ofBlog)).status).toBe("merged");
        expect(world.rounds.map(({ workspace }) => workspace.stream)).not.toContain(stream);
        expect(["ready", "running", "verifying"]).toContain((await statusOf(survivor, stream)).status);
        await endStopOfQueue(survivor);
      }
      await runUntilIdle(survivor);
      const isOpenedOnceBlogEntered = death.atCall === 1 && death.moment === "before";
      expect(await kindsInLogOf(survivor, stream)).toEqual(
        isOpenedOnceBlogEntered ? KINDS_OF_ONE_ON_TOP_OF_THE_TRUNK : KINDS_OF_ONE_PUT_ON_TOP_OF_THE_TRUNK,
      );
      expect(await kindsInLogOf(survivor, ofBlog)).toEqual(KINDS_OF_ONE_ON_TOP_OF_THE_TRUNK);
      expect(entriesInOrder(survivor)).toEqual([ofBlog, stream]);
    },
  );
});
