import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { takeIn } from "../../service/inbox.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { eventTypesOf } from "../../testing/after.ts";
import { askOneStepAfter } from "../../testing/divided.ts";
import { entriesInOrder, second } from "../../testing/entry-line.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { drainOn, liftDrainOn, ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import {
  expectNothingGoesOn,
  liftPauseOn,
  pauseOn,
  shopBesideBlogWithHandClock,
} from "../../testing/pauses-given.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { endStopOfQueue, leaveRunAskedByDeadProcess, stopQueue } from "../../testing/stopped-queues.ts";
import { historyOfBodies, planned } from "../../testing/stored.ts";

const REVISIT_MS = 10 * MS_PER_MINUTE;

describe("what a pause leaves for later", () => {
  it("is the park of a stream whose earlier one was cancelled", async () => {
    const { app } = shopBesideBlogWithHandClock();
    await plan(app, stream, oneStep);
    await askOneStepAfter(app, second, [stream]);
    await pauseOn(app, ON_SHOP);
    await tell(app, stream, { type: "CancelStream", why: "Dropped." });
    await runUntilIdle(app);
    expect(await eventTypesOf(app, second)).toEqual(["StreamPlanned"]);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(await statusOf(app, second)).toMatchObject({ status: "parked", reason: "after_ended" });
  });

  it("is a labelled issue, which is taken in and waits", async () => {
    const inbox = new FakeInbox();
    const app = testApplication({ inbox });
    const issue = waitingRequest(1, "Sell maps");
    await pauseOn(app, ON_SHOP);
    inbox.ask(TEST_PROJECT, issue);
    expect(await takeIn(app, TEST_PROJECT)).toEqual({ opened: [issue.stream], problems: [] });
    await expectNothingGoesOn(app);
    expect(await eventTypesOf(app, issue.stream)).toEqual(["StreamOpened"]);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, issue.stream)).status).toBe("merged");
  });
});

describe("a pause beside another order or a stopped queue", () => {
  it("is stronger than a drain of the other scope that names the stream, which goes on once the pause is lifted", async () => {
    const { app } = shopBesideBlogWithHandClock();
    await leaveRunAskedByDeadProcess(app);
    await plan(app, second, oneStep);
    await drainOn(app, ON_INSTALLATION, second);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([stream, second]);
  });

  it("takes the place of a drain and gives it back: what had started waits, then goes on, and nothing else", async () => {
    const { app } = shopBesideBlogWithHandClock();
    await leaveRunAskedByDeadProcess(app);
    await plan(app, second, oneStep);
    await drainOn(app, ON_SHOP);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);

    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream]);
    expect(await eventTypesOf(app, second)).toEqual(["StreamPlanned"]);
    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream, second]);
  });

  it("holds alone once the stop of the queue is over, and the stop holds alone once the pause is", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    await leaveRunAskedByDeadProcess(app);
    await stopQueue(app, undefined, { since: clock.now() });
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    await endStopOfQueue(app);
    await expectNothingGoesOn(app);

    await stopQueue(app, undefined, { since: clock.now(), id: "stop-2" });
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.requests).toEqual([]);
    expect(await nextWake(app)).toBe(clock.now() + REVISIT_MS);
  });
});

describe("a log written before there were orders, under a pause", () => {
  it("stays as it is, and goes on from there once the pause is lifted", async () => {
    const app = testApplication({});
    const older = historyOfBodies("stream-1", [
      [1, planned()],
      [2, { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } }],
      [
        3,
        {
          type: "RunPostponed",
          step: 0,
          attempt: 1,
          usage: NO_USAGE,
          runtime: "fake",
          until: 5,
          why: "out of quota",
        },
      ],
    ]);
    await app.store.transaction((tx) => tx.append(older));
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    expect(await startReadyStreams(app, undefined, new Set([stream]))).toBe(0);
    expect(await historyOf(app, stream)).toEqual(older);
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
