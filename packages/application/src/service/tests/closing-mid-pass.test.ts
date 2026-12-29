import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, passOverWaitGivenUp, WaitGivenUp } from "../../agent/closing.ts";
import { stopStreamOutsideItsWork } from "../../testing/beside-lasting-run.ts";
import { handClock } from "../../testing/clocks.ts";
import { readStoredWork, startBorosThatCloses, waitForEver } from "../../testing/closing-boros.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { leaveRunAskedByDeadProcess, readStopsOf, stopQueue } from "../../testing/stopped-queues.ts";
import { runUntilIdle } from "../run.ts";

function closeInTheMiddleOfPass(app: TestApplication) {
  const closing = new Closing();
  const closeBeforeStoreIsRead = () => {
    closing.beginClosing();
    return waitForEver();
  };
  return runUntilIdle(giveUpLongWaitsOnClosing(app, closing), closeBeforeStoreIsRead);
}

describe("a pass in the middle of which boros is told to close", () => {
  it("starts no stream", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);

    await closeInTheMiddleOfPass(app);

    expect((await statusOf(app, stream)).status).toBe("ready");
  });

  it("takes up no effect that waits, and looks for nothing that its work left running", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    const lookForProcesses = vi.spyOn(app.world, "processesEndedAfterWork");

    await closeInTheMiddleOfPass(app);

    expect((await statusOf(app, stream)).status).toBe("running");
    expect(app.world.opened).toEqual([]);
    expect(lookForProcesses).not.toHaveBeenCalled();
  });

  it("carries out no short effect either, and leaves it to the next one", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    const { pending } = await readStoredWork(app);

    await closeInTheMiddleOfPass(app);

    expect(pending).toHaveLength(1);
    expect((await readStoredWork(app)).pending).toEqual(pending);
  });

  it("takes up no stream that stopped outside its work, though its instant came", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await stopStreamOutsideItsWork(app, clock);
    clock.advance(MS_PER_DAY);

    await closeInTheMiddleOfPass(app);

    expect((await statusOf(app, stream)).status).toBe("parked");
  });

  it("starts no rehearsal of a stopped queue and sends no notice of it, though both are due", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await stopQueue(app, undefined, { since: InstantSchema.parse(1), ownerToldAt: undefined });
    clock.advance(MS_PER_DAY);
    const before = await readStopsOf(app);

    await closeInTheMiddleOfPass(app);

    expect(app.rehearsalTurns.asks).toBe(0);
    expect(app.world.noticesOfQueueStops).toEqual([]);
    expect(await readStopsOf(app)).toEqual(before);
  });
});

describe("a boros that is told to close before its first pass", () => {
  it("works at nothing, and does not wait", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    const wait = vi.fn(() => false);
    const before = () => {
      void boros.beginToClose();
    };
    const boros = startBorosThatCloses(app, { before, wait });

    await boros.working;

    expect(boros.seen).toEqual(["began", "ended"]);
    expect(wait).not.toHaveBeenCalled();
    expect((await statusOf(app, stream)).status).toBe("ready");
  });
});

describe("a wait that fails while boros is not closing", () => {
  it("fails with what went wrong, and is not taken for one that was given up", async () => {
    const failsAtOnce = () => Promise.reject(new Error("The disk is full."));

    await expect(new Closing().waitUntilClosing(failsAtOnce)).rejects.toThrow("The disk is full.");
  });
});

describe("what passes over a wait that was given up", () => {
  it("throws any other failure on", () => {
    expect(() => passOverWaitGivenUp(new WaitGivenUp())).not.toThrow();
    expect(() => passOverWaitGivenUp(new Error("The store is gone."))).toThrow("The store is gone.");
  });
});
