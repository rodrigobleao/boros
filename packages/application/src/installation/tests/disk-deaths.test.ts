import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";

/** Nothing on the disk: under any floor but zero. */
const FULL_BYTES = 0;

/** Room for the floor of the test policy, and more. */
const ROOM_BYTES = 10_000_000_000;

/**
 * Every call to the outside world of a stream of `twoSteps` that waited for a full disk, which was
 * then emptied: while it was full, none. Then the calls of a stream that never waited.
 */
const CALLS_ONCE_EMPTIED = twoSteps.length * CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

/** A stream planned while the disk is full, a pass that finds nothing to start, the disk emptied, and the work. */
async function waitedForTheDisk(app: TestApplication, disk: FakeDisk): Promise<void> {
  disk.free = FULL_BYTES;
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  disk.free = ROOM_BYTES;
  await runUntilIdle(app);
}

describe("the process dying at any call of a stream that waited for a full disk", () => {
  it("dies at every call that the work makes: none is left out, and none is made while the disk is full", async () => {
    const disk = new FakeDisk();
    const calls = await callsIn(testApplication({ disk }), (app) => waitedForTheDisk(app, disk));
    expect(calls).toBe(CALLS_ONCE_EMPTIED);
  });

  it.each(everyDeath(CALLS_ONCE_EMPTIED))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, with no attempt charged",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const disk = new FakeDisk();
      const dying = mortal(testApplication({ store, world, disk, ids: sequentialIds("first") }), death);
      await Promise.race([waitedForTheDisk(dying.app, disk), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, disk, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const runs = world.log.filter((line) => line.startsWith("run"));
      const neverReadWithoutChecks = { kind: "asked", reading: 1 };
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: neverReadWithoutChecks,
      });
      expect(runs.every((line) => line.endsWith("attempt 1"))).toBe(true);
      expect(world.log.filter((line) => line.startsWith("commit"))).toHaveLength(twoSteps.length);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
      // A run, or gates, that failed would be an event of its stream: none failed for the disk.
      const failed = (await historyOf(survivor, stream)).filter(({ body }) => body.type.endsWith("Failed"));
      expect(failed).toEqual([]);
    },
  );
});
