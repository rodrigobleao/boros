import { NO_USAGE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { endSessionForItsPlace } from "../../places/give-place.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { REVIEW } from "../../testing/invalid-requests.ts";
import {
  fromOwner,
  historyOf,
  oneStep,
  plan,
  statusOf,
  stream,
  tell,
  until,
} from "../../testing/requests.ts";
import {
  DONE_BY_ITSELF,
  givePlace,
  HALF_DONE,
  holdFirstSession,
  pendingOf,
  placeGivenIn,
  runAtWork,
  typesOf,
  withStop,
} from "../../testing/sessions-at-work.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { runUntilIdle } from "../run.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const THE_PLACE = "the place that the stream stream-1 gives";

const TWO_PLACES = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2 });
const DOES_NOT_END = () => Promise.reject(new Error("The process does not end."));

describe("a run that is ended for its place", () => {
  it("is ended for good with the setup before it, says what it consumed, and goes on in its session and its folder", async () => {
    const { app, working, run, work } = await runAtWork();
    expect(await givePlace(app)).toMatchObject({ kind: "accepted" });
    await working;

    expect(app.world.stopped).toEqual(work);
    expect(await placeGivenIn(app)).toMatchObject({
      step: 0,
      attempt: 1,
      agentBegan: true,
      usage: app.world.usage,
      session: `session-of-${run.run.id}`,
    });
    expect((await typesOf(app)).slice(0, 6)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "StreamGivingPlace",
      "PlaceGiven",
      "RunStarted",
      "RunSucceeded",
    ]);
    const [, again, ...others] = app.world.requests;
    expect(others).toEqual([]);
    expect(again).toMatchObject({ step: 0, attempt: 1, session: `session-of-${run.run.id}` });
    expect(again?.run.id).not.toBe(run.run.id);
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
  });

  it("has its first failure as its last word when it ends with no report, with no try after a pause", async () => {
    const { app, working } = await runAtWork(testApplication({ clock: handClock() }));
    app.world.listens = false;
    await givePlace(app);
    await working;

    expect(await placeGivenIn(app)).toStrictEqual({
      type: "PlaceGiven",
      step: 0,
      attempt: 1,
      agentBegan: true,
      usage: { ...NO_USAGE, notKnown: true },
    });
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
  });

  it("is ended with no other stream's work", async () => {
    const app = testApplication({ policy: TWO_PLACES });
    const other = StreamIdSchema.parse("stream-2");
    const session = holdFirstSession(app.world, "implement");
    let endOther = () => {};
    app.world.onRun = ({ workspace }) =>
      workspace.stream === stream
        ? { kind: "succeeded", summary: "done" }
        : new Promise((resolve) => {
            endOther = () => resolve({ kind: "succeeded", summary: "done" });
          });
    for (const id of [stream, other]) await plan(app, id, oneStep);
    const working = runUntilIdle(app);
    await until(async () => (await session.isAtWork()) && app.world.requests.length === 2);
    await givePlace(app);
    expect(app.world.stopped.map(({ ref }) => ref.stream)).toEqual([stream, stream]);
    endOther();
    await working;
    expect((await statusOf(app, other)).status).toBe("merged");
    expect(await typesOf(app, other)).not.toContain("PlaceGiven");
  });

  it("ends nothing of the next session when the same command comes again", async () => {
    const { app, working, work } = await runAtWork();
    let endNext = () => {};
    app.world.onRun = () =>
      new Promise((resolve) => {
        endNext = () => resolve({ kind: "succeeded", summary: "done" });
      });
    const meta = fromOwner("give-place");
    await endSessionForItsPlace(app, meta, stream);
    await until(() => app.world.requests.length === 2);
    expect(await endSessionForItsPlace(app, meta, stream)).toEqual({ kind: "duplicate" });
    expect(app.world.stopped).toEqual(work);
    endNext();
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is ended as well when the process that recorded the order asks again under the same command", async () => {
    const { app, working, work } = await runAtWork();
    const meta = fromOwner("give-place");
    await endSessionForItsPlace(withStop(app, DOES_NOT_END), meta, stream);
    expect(app.world.stopped).toEqual([]);

    expect(await endSessionForItsPlace(app, meta, stream)).toEqual({ kind: "duplicate" });
    expect(app.world.stopped).toEqual(work);
    await working;
    expect(await typesOf(app)).toContain("PlaceGiven");
  });
});

describe("a session that ends by itself as it is told to give its place", () => {
  it("has the order refused when its answer was recorded before, and nothing is ended", async () => {
    const troubles = new RecordedTroubles();
    const { app, session, working } = await runAtWork(testApplication({ troubles }));
    let endGates = () => {};
    app.world.onGates = () =>
      new Promise((resolve) => {
        endGates = () => resolve({ kind: "passed" });
      });
    session.endByItself(DONE_BY_ITSELF);
    await until(async () => (await typesOf(app)).includes("RunSucceeded"));
    const kept = await historyOf(app, stream);

    expect(await givePlace(app)).toMatchObject({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "verifying" },
    });
    expect(app.world.stopped).toEqual([]);
    expect(troubles.lastToldOf(THE_PLACE)).toBeUndefined();
    expect(await historyOf(app, stream)).toEqual(kept);
    await until(() => app.world.rounds.length === 1);
    endGates();
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has its answer count when it ends between the order and the stop", async () => {
    const { app, session, working, work } = await runAtWork();
    const endsFirst = withStop(app, async (each) => {
      session.endByItself(DONE_BY_ITSELF);
      await until(async () => (await typesOf(app)).includes("RunSucceeded"));
      await app.world.stop(each);
    });
    await givePlace(endsFirst);
    await working;

    expect(app.world.stopped).toEqual(work);
    expect((await typesOf(app)).slice(0, 5)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "StreamGivingPlace",
      "RunSucceeded",
      "GatesPassed",
    ]);
    expect(app.world.requests).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a run that waits for its next try after a failed one, told to give its place", () => {
  it("is tried at once, which starts nothing, and waits for what it waited for before", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onRun = () => {
      throw new Error("The runtime did not answer.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const [asked] = await pendingOf(app);
    expect(asked?.retryAt).toBeGreaterThan(clock.now());

    clock.advance(1);
    await givePlace(app);
    expect(await pendingOf(app)).toEqual([{ ...asked, retryAt: clock.now() }]);
    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    await runUntilIdle(app);

    expect(await placeGivenIn(app)).toEqual({
      type: "PlaceGiven",
      step: 0,
      attempt: 1,
      agentBegan: false,
    });
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1"]);
    expect(app.world.requests).toHaveLength(2);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a review that is ended for its place", () => {
  it("is asked again at the same round, and the stream reaches the trunk", async () => {
    const app = testApplication({ policy: REVIEW.policy });
    const session = holdFirstSession(app.world, REVIEW.purpose);
    await REVIEW.start(app);
    const working = runUntilIdle(app);
    await until(session.isAtWork);
    await givePlace(app);
    await working;

    expect(app.world.requests.map(({ purpose, attempt }) => [purpose, attempt])).toEqual([
      ["implement", 1],
      ["review", 1],
      ["review", 1],
    ]);
    expect(app.world.stopped).toEqual([{ kind: "run", ref: app.world.requests[1]?.run }]);
    expect(await placeGivenIn(app)).toMatchObject({ work: "review", agentBegan: true });
    expect((await typesOf(app)).slice(-4)).toEqual([
      "PlaceGiven",
      "PlaceTakenAgain",
      "ReviewPassed",
      "StreamMerged",
    ]);
  });
});

describe("a cancel while the place is being given", () => {
  it("parks the stream at the last word of its run, told once, and taken up again it goes on in the same session", async () => {
    const { app, working, run } = await runAtWork();
    await givePlace(withStop(app, DOES_NOT_END));
    await tell(app, stream, cancel);
    await working;

    expect(await typesOf(app)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "StreamGivingPlace",
      "StreamStopping",
      "WorkStopped",
      "StreamParked",
    ]);
    expect(app.world.notices).toHaveLength(1);

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.requests[1]).toMatchObject({ attempt: 1, session: `session-of-${run.run.id}` });
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
  });
});
