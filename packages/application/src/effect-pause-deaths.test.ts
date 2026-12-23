import { type Instant, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type HandClock, handClock, sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf } from "./testing/requests.ts";

const failing = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const streams = [failing, other];

/**
 * Every call to the outside world while two streams of one step each work at once, and the seal
 * of the first fails once: for each, its workspace, its run, its candidate, its gates and its
 * seal, the trunk and the notice that it is over; the seal of the first once more; and a round of
 * gates and the trunk again for the second, which the first entered the trunk ahead of.
 */
const CALLS_WITH_ONE_FAILED_SEAL = 18;

/**
 * A world whose first seal of the first stream fails, which notes every seal that was tried while
 * an instant of its next try was still ahead in the store: a try that came before its pause was over.
 */
function worldOf(store: MemoryStore, clock: HandClock) {
  const world = new FakeWorld();
  const early: Instant[] = [];
  const seal = world.seal.bind(world);
  let failed = false;
  world.seal = async (project, id, label) => {
    const pending = await store.transaction((tx) => tx.pendingEffects());
    const ahead = pending.filter((each) => each.stream === id && (each.retryAt ?? 0) > clock.now());
    early.push(...ahead.map(() => clock.now()));
    if (id === failing && !failed) {
      failed = true;
      throw new Error("the disk is busy");
    }
    return seal(project, id, label);
  };
  return { world, early };
}

async function work(app: TestApplication, clock: HandClock): Promise<void> {
  for (const id of streams) await plan(app, id, oneStep);
  await runPastPauses(app, clock);
}

describe("the process dying while an effect fails and waits for its next try", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const store = new MemoryStore();
    const clock = handClock();
    const { world } = worldOf(store, clock);
    const calls = await callsIn(testApplication({ store, world, clock }), (app) => work(app, clock));
    expect(calls).toBe(CALLS_WITH_ONE_FAILED_SEAL);
  });

  it.each(everyDeath(CALLS_WITH_ONE_FAILED_SEAL))(
    "at call $atCall, $moment it took effect: a new process waits for the next try, makes it, and ends as one that lived",
    async (death) => {
      const store = new MemoryStore();
      const clock = handClock();
      const { world, early } = worldOf(store, clock);
      const dying = mortal(testApplication({ store, world, clock, ids: sequentialIds("first") }), death);
      await Promise.race([work(dying.app, clock), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, clock, ids: sequentialIds("second") });
      await runPastPauses(survivor, clock);

      expect(early).toEqual([]);
      for (const id of streams) {
        expect((await statusOf(survivor, id)).status).toBe("merged");
        const sealed = (await historyOf(survivor, id)).filter((event) => event.body.type === "StepSealed");
        expect(sealed).toHaveLength(oneStep.length);
      }
      expect(world.log.filter((line) => line.startsWith("commit"))).toHaveLength(streams.length);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(streams.length);
      expect(new Set(world.notices.map((notice) => notice.id)).size).toBe(streams.length);
    },
  );
});
