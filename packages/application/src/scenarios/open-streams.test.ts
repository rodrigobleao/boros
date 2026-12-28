import { isOpen, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../log/history.ts";
import { runUntilIdle, startReadyStreams } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;
const authorize = { type: "AuthorizeStream" } as const;
const other = StreamIdSchema.parse("stream-2");

const openIn = (app: TestApplication) => app.store.transaction((tx) => tx.openStreams());

/** The streams that are open as their events tell it, which is what the store has to have been told. */
function openByTheLog(app: TestApplication) {
  return app.store.transaction(async (tx) => {
    const open = [];
    for (const id of await tx.streams()) if (isOpen(stateOf(await tx.eventsOf(id)))) open.push(id);
    return open;
  });
}

describe("whether a stream is open, as the store is told with its events", () => {
  it("is open from its request and while it works, and no longer once it is in the trunk", async () => {
    const app = testApplication({});
    await plan(app, stream, twoSteps);
    expect(await openIn(app)).toEqual([stream]);
    await startReadyStreams(app);
    expect((await statusOf(app, stream)).status).toBe("running");
    expect(await openIn(app)).toEqual([stream]);

    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await openIn(app)).toEqual([]);
  });

  it("is not open once it is cancelled, and is open again once it is taken up", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await tell(app, stream, cancel);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await openIn(app)).toEqual([other]);

    await tell(app, stream, resume);
    expect(await openIn(app)).toEqual([stream, other]);
  });

  it("stays open when it stopped for a reason outside its work, also with no turn of the policy left", async () => {
    const clock = handClock();
    const never = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const app = testApplication({ clock, policy: never });
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    // The owner may raise the turns of the policy, and the stream has to be found then.
    expect(await openIn(app)).toEqual([stream]);
  });

  it("is not open once it stopped for what its work was judged to be", async () => {
    const app = testApplication({});
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    expect(await openIn(app)).toEqual([]);
  });

  it("is left as it was by a command that the rules of the stream refuse", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await tell(app, stream, cancel);
    expect(await tell(app, stream, authorize)).toMatchObject({ kind: "rejected" });
    expect(await tell(app, other, resume)).toMatchObject({ kind: "rejected" });
    expect(await openIn(app)).toEqual([other]);
  });
});

/** A stream of two steps asked for beside one that is cancelled at once, so that one is open and one is not. */
async function ask(app: TestApplication): Promise<void> {
  await plan(app, stream, twoSteps);
  await plan(app, other, oneStep);
  await tell(app, other, cancel);
}

const NOTICE_OF_THE_CANCELLED_STREAM = 1;
const CALLS = NOTICE_OF_THE_CANCELLED_STREAM + twoSteps.length * CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call to the outside world", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication({}), async (app) => {
      await ask(app);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the store was told of each stream what its events say",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const dying = mortal(testApplication({ store, world, ids: sequentialIds("first") }), death);
      await ask(dying.app);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, ids: sequentialIds("second") });
      const left = await openIn(survivor);
      expect(left).toEqual(await openByTheLog(survivor));
      // Only the last call, the notice that the stream is over, comes after it reached the trunk.
      expect(left).toEqual(death.atCall === CALLS ? [] : [stream]);

      await runUntilIdle(survivor);
      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(await openIn(survivor)).toEqual([]);
      expect(await openByTheLog(survivor)).toEqual([]);
    },
  );
});
