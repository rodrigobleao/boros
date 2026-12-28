import { MS_PER_DAY, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { NotRecorded } from "../log/handle-command.ts";
import { runUntilIdle } from "../service/run.ts";
import { eventTypesOf } from "../testing/after.ts";
import { handClock } from "../testing/clocks.ts";
import {
  answerPlanning,
  ask,
  carryingAtMost,
  firstPart,
  secondPart,
  shop,
  storeWithTransactions,
  streamsIn,
  thirdPart,
  threeSteps,
} from "../testing/divided.ts";
import { testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf } from "../testing/requests.ts";

const PARTS = [firstPart, secondPart, thirdPart];

describe("a plan whose parts cannot all be opened", () => {
  const failingAt = (store: MemoryStore, stream: StreamId) =>
    storeWithTransactions(store, (tx) => ({
      ...tx,
      append: (events) => {
        if (events.some(({ meta }) => meta.stream === stream)) throw new Error("The disk is full.");
        return tx.append(events);
      },
    }));

  it.each([shop, ...PARTS])("leaves nothing of the request when the store fails at %s", async (stream) => {
    const store = new MemoryStore();
    const policy = carryingAtMost(1);
    const app = testApplication({ policy, store: failingAt(store, stream) });
    await expect(ask(app, shop, { steps: threeSteps })).rejects.toThrow("The disk is full.");
    expect(store.allEvents()).toEqual([]);

    const mended = testApplication({ policy, store });
    expect((await ask(mended, shop, { steps: threeSteps })).kind).toBe("accepted");
    expect(await streamsIn(mended)).toEqual([shop, ...PARTS]);
  });

  const hidingUntilFirstAppend = (store: MemoryStore, hidden: StreamId) =>
    storeWithTransactions(store, (tx) => {
      let hasAppended = false;
      return {
        ...tx,
        eventsOf: (stream) => (stream === hidden && !hasAppended ? [] : tx.eventsOf(stream)),
        append: (events) => {
          hasAppended = true;
          return tx.append(events);
        },
      };
    });

  it("leaves nothing of the request when a part has the name of a stream that the store did not show", async () => {
    const store = new MemoryStore();
    const app = testApplication({
      policy: carryingAtMost(1),
      store: hidingUntilFirstAppend(store, secondPart),
    });
    await plan(app, secondPart, oneStep);
    const before = [...store.allEvents()];

    await expect(ask(app, shop, { steps: threeSteps })).rejects.toThrow(
      new NotRecorded("The stream shop cannot be divided: its part shop-2 was rejected."),
    );
    expect(store.allEvents()).toStrictEqual(before);
  });

  it("leaves no plan and no part, and the stream that a planner answered is stopped with why after its tries", async () => {
    const store = new MemoryStore();
    const clock = handClock();
    const earlier = testApplication({ store, clock });
    await plan(earlier, thirdPart, oneStep);
    await runUntilIdle(earlier);
    const app = {
      ...earlier,
      policy: carryingAtMost(1),
      store: hidingUntilFirstAppend(store, thirdPart),
    };
    answerPlanning(app);
    await ask(app, shop);
    await runUntilIdle(app);
    expect((await statusOf(app, shop)).status).toBe("planning");
    while ((await statusOf(app, shop)).status === "planning") {
      clock.advance(MS_PER_DAY);
      await runUntilIdle(app);
    }

    expect(await statusOf(app, shop)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The stream shop cannot be divided: its part shop-3 was rejected.",
    });
    expect(await eventTypesOf(app, shop)).toEqual(["StreamOpened", "PlanningStarted", "StreamParked"]);
    expect(await streamsIn({ store })).toEqual([thirdPart, shop]);
  });
});
