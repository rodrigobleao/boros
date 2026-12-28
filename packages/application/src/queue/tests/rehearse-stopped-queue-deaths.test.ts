import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "../../service/front.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_STARTING_BOROS,
} from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { leftByRehearsalsIn } from "../../testing/rehearsals.ts";
import { historyOf, statusOf, stream } from "../../testing/requests.ts";
import { abortGatesOf, parkByCause, readStopsOf, stopQueueByCause } from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;

const TURN_TAKEN = 1;
const ROUNDS_FORGOTTEN_AND_WORKSPACE_DISCARDED = 3;
const WORKSPACE_OF_TRUNK_MADE = 1;
const CALLS_OF_A_REHEARSAL =
  TURN_TAKEN +
  ROUNDS_FORGOTTEN_AND_WORKSPACE_DISCARDED +
  WORKSPACE_OF_TRUNK_MADE +
  CALLS_OF_A_LOCAL_ROUND +
  ROUNDS_FORGOTTEN_AND_WORKSPACE_DISCARDED;
const CALLS_OF_THE_STREAM_TAKEN_UP = CALLS_OF_A_STEP - CALLS_OF_A_RUN + CALLS_FROM_THE_TRUNK_ON;
const CALLS_UNTIL_REHEARSAL_ENDS = CALLS_OF_STARTING_BOROS + CALLS_OF_A_REHEARSAL;
const CALLS = CALLS_UNTIL_REHEARSAL_ENDS + CALLS_OF_THE_STREAM_TAKEN_UP;

function workUntilNothingIsDue(app: TestApplication): Promise<void> {
  return workUntilTold(app, { before: () => {}, wait: () => false });
}

async function leaveRehearsalOfStoppedQueueDue() {
  const [store, world, clock] = [new MemoryStore(), new FakeWorld(), handClock()];
  const startBoros = (ids: string) => testApplication({ store, world, clock, ids: sequentialIds(ids) });
  const app = startBoros("before");
  await parkByCause(app, [stream]);
  await stopQueueByCause(app);
  abortGatesOf(app, () => false);
  clock.advance(PACE_MS);
  return startBoros;
}

describe("the process dying at any call of the rehearsal of a stopped queue, or after it", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const startBoros = await leaveRehearsalOfStoppedQueueDue();
    expect(await callsIn(startBoros("first"), workUntilNothingIsDue)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the stop stands until a rehearsal is recorded, and the next boros ends it once",
    async (death) => {
      const startBoros = await leaveRehearsalOfStoppedQueueDue();
      const dying = mortal(startBoros("first"), death);
      await Promise.race([workUntilNothingIsDue(dying.app), dying.died]);
      await dying.atRest();

      const survivor = startBoros("second");
      const isRehearsalRecorded = death.atCall > CALLS_UNTIL_REHEARSAL_ENDS;
      const [stop] = await readStopsOf(survivor);
      expect(stop?.ended?.resumed).toEqual(isRehearsalRecorded ? [stream] : undefined);
      expect(stop?.lastRehearsalNotPassedAt).toBeUndefined();

      await workUntilNothingIsDue(survivor);
      expect(survivor.rehearsalTurns.asks).toBe(isRehearsalRecorded ? 0 : 1);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(await readStopsOf(survivor)).toMatchObject([{ id: "stop-1", ended: { resumed: [stream] } }]);
      const resumes = (await historyOf(survivor, stream)).filter(({ body }) => body.type === "StreamResumed");
      expect(resumes).toHaveLength(1);
      const left = await leftByRehearsalsIn(survivor);
      expect(left.filter((each) => each.includes("rehearsal-"))).toEqual([]);
    },
  );
});
