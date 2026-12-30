import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { entriesInOrder, kindsInLogOf } from "../../testing/entry-line.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { drainNaming, liftDrainOn, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { oneStep, plan, stream } from "../../testing/requests.ts";
import { giveOrderToHoldBack } from "../give-order.ts";

const [held, named] = [StreamIdSchema.parse("held-back"), StreamIdSchema.parse("named")];
const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const CALLS_OF_A_STREAM = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const NOTICE_OF_THE_END = 1;
const CALLS_WHILE_DRAINED = 2 * CALLS_OF_A_STREAM + NOTICE_OF_THE_END;
const KINDS_OF_ONE_THAT_ENTERED =
  "StreamPlanned RunStarted RunSucceeded GatesPassed StepSealed ChangeAssessed StreamMerged".split(" ");

function worldWhoseFirstRunDrains(store: MemoryStore): FakeWorld {
  const world = new FakeWorld();
  world.onRun = async ({ workspace }) => {
    if (workspace.stream !== stream) return DONE;
    const app = testApplication({ store, policy, world, ids: sequentialIds("of-the-run") });
    for (const id of [held, named]) await plan(app, id, oneStep);
    await giveOrderToHoldBack(app, ON_SHOP, drainNaming(named));
    return DONE;
  };
  return world;
}

async function workWhileDrained(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function expectOnlyHeldIsLeft(app: TestApplication): Promise<void> {
  const kindsOf = (id: StreamId) => kindsInLogOf(app, id);
  expect(entriesInOrder(app)).toEqual([stream, named]);
  for (const id of [stream, named]) expect(await kindsOf(id)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
  expect(await kindsOf(held)).toEqual(["StreamPlanned"]);
}

describe("the process dying at any call while a project is drained", () => {
  it("dies at every call that the work makes, before the drain is lifted and after: none is left out", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store, policy, world: worldWhoseFirstRunDrains(store) });
    expect(await callsIn(app, workWhileDrained)).toBe(CALLS_WHILE_DRAINED);
    await expectOnlyHeldIsLeft(app);
    await liftDrainOn(app, ON_SHOP);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_OF_A_STREAM);
  });

  it.each(everyDeath(CALLS_WHILE_DRAINED + CALLS_OF_A_STREAM))(
    "at call $atCall, $moment it took effect: a new process holds the same, and ends as one that lived",
    async (death) => {
      const store = new MemoryStore();
      const world = worldWhoseFirstRunDrains(store);
      const dying = mortal(testApplication({ store, policy, world, ids: sequentialIds("first") }), death);
      const isDrained = { still: true };
      const work = async () => {
        await workWhileDrained(dying.app);
        isDrained.still = false;
        await liftDrainOn(dying.app, ON_SHOP);
        await runUntilIdle(dying.app);
      };
      await Promise.race([work(), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, policy, world, ids: sequentialIds("second") });
      if (isDrained.still) {
        await runUntilIdle(survivor);
        await expectOnlyHeldIsLeft(survivor);
        await liftDrainOn(survivor, ON_SHOP);
      }
      await runUntilIdle(survivor);
      expect(entriesInOrder(survivor)).toEqual([stream, named, held]);
      expect(await kindsInLogOf(survivor, held)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
      const told = world.noticesOfDrains.map(({ id }) => id);
      expect([1, 2]).toContain(told.length);
      expect(new Set(told).size).toBe(1);
    },
  );
});
