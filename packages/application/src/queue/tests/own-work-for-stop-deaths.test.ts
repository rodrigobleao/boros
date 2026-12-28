import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_LOCAL_ROUND, CALLS_OF_A_PLANNING, CALLS_OF_A_RUN } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf } from "../../testing/requests.ts";
import { abortGatesOf, listStreamsOf, readStopsOf } from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const SHOP_OF_BOROS = ProjectConfigSchema.parse({ ...TEST_PROJECT, selfUpdate: true });
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const own = StreamIdSchema.parse("improve-tests-cannot-run");

const NOTICE_OF_THE_PARK = 1;
const CALLS_OF_A_STREAM_THAT_PARKS = CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND + NOTICE_OF_THE_PARK;
const NOTICE_OF_THE_STOP = 1;
const CALLS = 2 * CALLS_OF_A_STREAM_THAT_PARKS + NOTICE_OF_THE_STOP + CALLS_OF_A_PLANNING;

async function leaveTwoStreamsReady() {
  const [store, world, clock] = [new MemoryStore(), new FakeWorld(), handClock()];
  const startBoros = (ids: string) =>
    testApplication({
      store,
      world,
      clock,
      policy: ONE_PLACE,
      project: SHOP_OF_BOROS,
      ids: sequentialIds(ids),
    });
  const app = startBoros("before");
  abortGatesOf(app, () => true);
  for (const id of [books, maps]) await plan(app, id, oneStep);
  return { startBoros, clock };
}

describe("the process dying at any call up to the plan of the work that boros asks for a stop", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const { startBoros } = await leaveTwoStreamsReady();
    expect(await callsIn(startBoros("first"), runUntilIdle)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the work is asked for once, the stop names it, and it reaches the trunk once the queue goes on",
    async (death) => {
      const { startBoros, clock } = await leaveTwoStreamsReady();
      const dying = mortal(startBoros("first"), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = startBoros("second");
      await runUntilIdle(survivor);
      expect(await listStreamsOf(survivor, SHOP_OF_BOROS)).toEqual([books, maps, own]);
      expect(await readStopsOf(survivor)).toMatchObject([{ streams: [books, maps], ownStream: own }]);
      const kinds = (await historyOf(survivor, own)).map(({ body }) => body.type);
      expect(kinds).toEqual(["StreamOpened", "PlanningStarted", "StreamPlanned"]);

      abortGatesOf(survivor, () => false);
      clock.advance(PACE_MS);
      await runUntilIdle(survivor);
      expect((await statusOf(survivor, own)).status).toBe("merged");
      expect(await listStreamsOf(survivor, SHOP_OF_BOROS)).toEqual([books, maps, own]);
      expect(await readStopsOf(survivor)).toMatchObject([
        { ownStream: own, ended: { resumed: [books, maps] } },
      ]);
    },
  );
});
