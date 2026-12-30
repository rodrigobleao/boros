import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  TRUNK_COMMIT_ASKED,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { entriesInOrder, kindsInLogOf } from "../../testing/entry-line.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { ON_SHOP, PAUSE } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn } from "../../testing/pauses-given.ts";
import { oneStep, plan, stream } from "../../testing/requests.ts";
import { giveOrderToHoldBack } from "../give-order.ts";

const waiting = StreamIdSchema.parse("waiting");
const CALLS_UNTIL_THE_ANSWER_WAITS = CALLS_OF_A_RUN - TRUNK_COMMIT_ASKED;
const CALLS_OF_A_STEP_THAT_RAN = CALLS_OF_A_STEP - CALLS_UNTIL_THE_ANSWER_WAITS;
const REBASED = 1;
const CALLS_OF_BOTH_ENTRIES = REBASED + CALLS_OF_A_LOCAL_ROUND + 2 * CALLS_FROM_THE_TRUNK_ON;
const CALLS_ONCE_LIFTED = CALLS_OF_A_STEP_THAT_RAN + CALLS_OF_A_STEP + CALLS_OF_BOTH_ENTRIES;
const KINDS_OF_ONE_THAT_ENTERED =
  "StreamPlanned RunStarted RunSucceeded GatesPassed StepSealed ChangeAssessed StreamMerged".split(" ");

function worldWhoseFirstRunPauses(store: MemoryStore): FakeWorld {
  const world = new FakeWorld();
  world.onRun = async ({ workspace }) => {
    if (workspace.stream !== stream) return DONE;
    const app = testApplication({ store, world, ids: sequentialIds("of-the-run") });
    await plan(app, waiting, oneStep);
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    return DONE;
  };
  return world;
}

async function workUntilPaused(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function expectBothAreLeft(app: TestApplication): Promise<void> {
  expect(await kindsInLogOf(app, stream)).toEqual(["StreamPlanned", "RunStarted"]);
  expect(await kindsInLogOf(app, waiting)).toEqual(["StreamPlanned"]);
}

describe("the process dying at any call while a project is paused", () => {
  it("dies at every call that the work makes, before the pause is lifted and after: none is left out", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store, world: worldWhoseFirstRunPauses(store) });
    expect(await callsIn(app, workUntilPaused)).toBe(CALLS_UNTIL_THE_ANSWER_WAITS);
    await expectBothAreLeft(app);
    await liftPauseOn(app, ON_SHOP);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_ONCE_LIFTED);
  });

  it.each(everyDeath(CALLS_UNTIL_THE_ANSWER_WAITS + CALLS_ONCE_LIFTED))(
    "at call $atCall, $moment it took effect: a new process holds the same, and ends as one that lived",
    async (death) => {
      const store = new MemoryStore();
      const world = worldWhoseFirstRunPauses(store);
      const dying = mortal(testApplication({ store, world, ids: sequentialIds("first") }), death);
      const isPaused = { still: true };
      const work = async () => {
        await workUntilPaused(dying.app);
        isPaused.still = false;
        await liftPauseOn(dying.app, ON_SHOP);
        await runUntilIdle(dying.app);
      };
      await Promise.race([work(), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, ids: sequentialIds("second") });
      if (isPaused.still) {
        await runUntilIdle(survivor);
        await expectBothAreLeft(survivor);
        await liftPauseOn(survivor, ON_SHOP);
      }
      await runUntilIdle(survivor);
      expect(entriesInOrder(survivor).toSorted()).toEqual([stream, waiting]);
      for (const id of [stream, waiting]) {
        const kinds = (await kindsInLogOf(survivor, id)).filter((kind) => kind !== "StreamRebased");
        expect([...new Set(kinds)]).toEqual(KINDS_OF_ONE_THAT_ENTERED);
      }
      expect(world.requests.map(({ attempt }) => attempt)).toEqual([1, 1]);
    },
  );
});
