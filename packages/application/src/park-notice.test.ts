import { MS_PER_SECOND, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle, startReadyStreams } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { oneStep, plan, statusOf, stream, tell, until } from "./testing/requests.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

const FIRST_PAUSE_MS = TEST_POLICY.effectTries.firstPauseSeconds * MS_PER_SECOND;
const SECOND_PAUSE_MS = 2 * FIRST_PAUSE_MS;

const pendingOf = (app: ReturnType<typeof testApplication>) =>
  app.store.transaction((tx) => tx.pendingEffects());

/** A stream whose run fails until it parks for that, and whose notice of the park fails once: it waits for its next try. */
async function parkedWithItsNoticeWaiting() {
  const clock = handClock();
  const app = testApplication({ clock });
  const runtime = { away: true };
  app.world.onRun = () => {
    if (runtime.away) throw new Error("The runtime did not answer.");
    return new Promise<never>(() => {});
  };
  let notices = 0;
  app.world.onNotice = () => {
    if (++notices === 1) throw new Error("the receiver is away");
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  clock.advance(FIRST_PAUSE_MS);
  await runUntilIdle(app);
  clock.advance(SECOND_PAUSE_MS);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
  expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Announce", ending: "parked" } }]);
  runtime.away = false;
  return { app, clock };
}

describe("the notice of a park that waits for its next try", () => {
  it("is given up once the owner takes the stream up again, and holds back none of its work", async () => {
    const { app } = await parkedWithItsNoticeWaiting();
    const tried = app.world.requests.length;

    await tell(app, stream, { type: "ResumeStream" });
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === tried + 1);
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "ExecuteRun" } }]);

    await tell(app, stream, cancel);
    await working;
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    // The park that was taken back is not told: only the end that holds is, once.
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "cancelled" }]);
    expect(await pendingOf(app)).toEqual([]);
  });

  it("is the only one given up: the notices and the work of the other streams stay as they are", async () => {
    const { app } = await parkedWithItsNoticeWaiting();
    const ended = StreamIdSchema.parse("stream-2");
    const waiting = StreamIdSchema.parse("stream-3");
    app.world.onNotice = (notice) => {
      if (notice.stream === ended) throw new Error("the receiver is away");
    };
    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    await plan(app, ended, oneStep);
    await runUntilIdle(app);
    await plan(app, waiting, oneStep);
    await startReadyStreams(app);

    await tell(app, stream, { type: "ResumeStream" });

    const pending = await pendingOf(app);
    expect(pending.map((each) => [each.stream, each.effect.kind])).toEqual([
      [ended, "Announce"],
      [ended, "ReadTrunk"],
      [waiting, "ExecuteRun"],
    ]);
  });

  it("is given up when the stream is cancelled while it waits, as when it is taken up again", async () => {
    const { app, clock } = await parkedWithItsNoticeWaiting();

    await tell(app, stream, cancel);
    expect(await pendingOf(app)).toEqual([]);
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    expect(app.world.notices).toEqual([]);
  });

  it("is told when the stream stays parked: only a command to it gives it up", async () => {
    const { app, clock } = await parkedWithItsNoticeWaiting();
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "effect_failed" }]);
    expect(await pendingOf(app)).toEqual([]);
  });
});
