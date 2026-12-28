import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_OF_A_LOCAL_ROUND, CALLS_OF_A_RUN } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf } from "../testing/requests.ts";
import { abortGatesOf, CAUSE_ABORTED, readStopsOf } from "../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");

const NOTICE_OF_THE_PARK = 1;
const CALLS_OF_A_STREAM_THAT_PARKS = CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND + NOTICE_OF_THE_PARK;
const NOTICE_OF_THE_STOP = 1;
const CALLS = 2 * CALLS_OF_A_STREAM_THAT_PARKS + NOTICE_OF_THE_STOP;

async function leaveThreeStreamsReady() {
  const [store, world, clock] = [new MemoryStore(), new FakeWorld(), handClock()];
  const startBoros = (ids: string) =>
    testApplication({ store, world, clock, policy: ONE_PLACE, ids: sequentialIds(ids) });
  const app = startBoros("before");
  abortGatesOf(app, () => true);
  for (const id of [books, maps, games]) await plan(app, id, oneStep);
  return { startBoros, clock };
}

describe("the process dying at any call up to the failure that stops the queue, or after it", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const { startBoros } = await leaveThreeStreamsReady();
    expect(await callsIn(startBoros("first"), runUntilIdle)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: there is one stop, told under one id, no third session, and a passing rehearsal lets all go on",
    async (death) => {
      const { startBoros, clock } = await leaveThreeStreamsReady();
      const dying = mortal(startBoros("first"), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = startBoros("second");
      await runUntilIdle(survivor);
      const stop = { ...CAUSE_ABORTED, streams: [books, maps] };
      expect(await readStopsOf(survivor)).toMatchObject([stop]);
      for (const id of [books, maps])
        expect((await kindsInLogOf(survivor, id)).filter((kind) => kind === "GatesCouldNotRun")).toHaveLength(
          1,
        );
      const [recorded] = await readStopsOf(survivor);
      expect(recorded?.ownerToldAt).toBe(clock.now());
      const told = survivor.world.noticesOfQueueStops.map(({ id }) => id);
      expect([1, 2]).toContain(told.length);
      expect(new Set(told)).toEqual(new Set([recorded?.id]));
      expect(await kindsInLogOf(survivor, games)).toEqual(["StreamPlanned"]);
      expect(survivor.world.requests.map(({ workspace }) => workspace.stream)).not.toContain(games);

      abortGatesOf(survivor, () => false);
      clock.advance(PACE_MS);
      await runUntilIdle(survivor);
      for (const id of [books, maps, games]) expect((await statusOf(survivor, id)).status).toBe("merged");
      expect(await readStopsOf(survivor)).toMatchObject([{ ...stop, ended: { resumed: [books, maps] } }]);
      expect(survivor.world.noticesOfQueueStops).toHaveLength(told.length);
    },
  );
});
