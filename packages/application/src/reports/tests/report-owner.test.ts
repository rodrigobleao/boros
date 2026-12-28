import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { type FakeEnding, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { heldAfterAClash } from "../../testing/record-logs.ts";
import { historyOf, oneStep, plan, tell, until } from "../../testing/requests.ts";
import { historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { reportOf } from "../report.ts";

const id = (name: string) => StreamIdSchema.parse(name);

/** How long boros waits before it takes up by itself a stream that stopped for a reason outside its work. */
const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;
const noAnswer = () => {
  throw new Error("The remote did not answer.");
};

/** A stream that could not enter the trunk, and that the owner told to go on: it then merged. */
async function resumedByOwner() {
  const clock = handClock();
  const app = testApplication({ clock });
  app.world.onIntegrate = noAnswer;
  await plan(app, id("nudged"), oneStep);
  // The trunk is tried again after each pause of the policy before the stream stops for it.
  await runPastPauses(app, clock);
  app.world.onIntegrate = () => undefined;
  await tell(app, id("nudged"), { type: "ResumeStream" });
  await runUntilIdle(app);
  return historyOf(app, id("nudged"));
}

/** A stream that could not enter the trunk, and that boros took up by itself once the wait was over. */
async function resumedByBoros() {
  const clock = handClock();
  const app = testApplication({ clock });
  app.world.onIntegrate = noAnswer;
  await plan(app, id("revisited"), oneStep);
  await runPastPauses(app, clock);
  app.world.onIntegrate = () => undefined;
  clock.advance(REVISIT_WAIT_MS);
  await runUntilIdle(app);
  return historyOf(app, id("revisited"));
}

/** A stream whose change holds a secret: the owner let it into the trunk once it was parked for that. */
async function authorizedByOwner() {
  const reviewer = { runtime: "other-family", model: "reader" };
  const policy = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, review: reviewer } });
  const app = testApplication({ policy });
  app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await plan(app, id("held"), oneStep);
  await runUntilIdle(app);
  await tell(app, id("held"), { type: "AuthorizeStream" });
  await runUntilIdle(app);
  return historyOf(app, id("held"));
}

/** A stream that the owner cancelled before it started, and then told to go on: it then merged. */
async function cancelledThenResumed() {
  const app = testApplication({});
  await plan(app, id("again"), oneStep);
  await tell(app, id("again"), { type: "CancelStream" });
  await tell(app, id("again"), { type: "ResumeStream" });
  await runUntilIdle(app);
  return historyOf(app, id("again"));
}

/** A stream that the owner cancelled while an agent worked for it: the work was stopped. */
async function stoppedByOwner() {
  const app = testApplication({});
  app.world.onRun = () => new Promise<FakeEnding>(() => {});
  await plan(app, id("dropped"), oneStep);
  const working = runUntilIdle(app);
  await until(() => app.world.requests.length === 1);
  await tell(app, id("dropped"), { type: "CancelStream" });
  await working;
  return historyOf(app, id("dropped"));
}

async function mergedAlone(name: string, app = testApplication({})) {
  await plan(app, id(name), oneStep);
  await runUntilIdle(app);
  return historyOf(app, id(name));
}

const none = { resumed: 0, authorized: 0, cancelled: 0, streams: 0 };

describe("the report of how often the owner stepped in", () => {
  it("counts each resume, authorization and cancel of the owner once, and each stream once however often", async () => {
    const histories = [
      await resumedByOwner(),
      await authorizedByOwner(),
      await cancelledThenResumed(),
      await stoppedByOwner(),
      await mergedAlone("alone"),
    ];

    expect(reportOf(histories)).toMatchObject({
      merged: 4,
      owner: { resumed: 2, authorized: 1, cancelled: 2, streams: 4 },
      mergedWithoutOwner: 1,
    });
    const [nudged, held, again, dropped] = histories.map((history) => reportOf([history]));
    expect(nudged).toMatchObject({
      merged: 1,
      owner: { ...none, resumed: 1, streams: 1 },
      mergedWithoutOwner: 0,
    });
    expect(held).toMatchObject({
      merged: 1,
      owner: { ...none, authorized: 1, streams: 1 },
      mergedWithoutOwner: 0,
    });
    expect(again?.owner).toEqual({ resumed: 1, authorized: 0, cancelled: 1, streams: 1 });
    // The park that the last word of the stopped work causes is boros's, not a second cancel.
    expect(dropped).toMatchObject({ parked: { cancelled: 1 }, owner: { ...none, cancelled: 1, streams: 1 } });
  });

  it("does not count what boros did by itself: a stream it took up again and that merged needed nobody", async () => {
    const history = await resumedByBoros();
    expect(history.filter(({ body }) => body.type === "StreamResumed")).toHaveLength(1);

    expect(reportOf([history])).toMatchObject({ merged: 1, owner: none, mergedWithoutOwner: 1 });
  });

  it("counts once an authorization that held for the repair of the change, which the owner did not give again", async () => {
    const history = await heldAfterAClash();
    expect(history.filter(({ body }) => body.type === "AuthorizationHeld")).toHaveLength(1);

    expect(reportOf([history])).toMatchObject({
      merged: 1,
      owner: { ...none, authorized: 1, streams: 1 },
      mergedWithoutOwner: 0,
    });
  });

  it("counts as a cancel only a park for a cancel, whoever is behind the event", () => {
    const history = historyOfBodies("tried", [
      [1_000, planned()],
      [2_000, parked("It gave up.")],
    ]);
    expect(reportOf([history]).owner).toEqual(none);
  });

  it("leaves out the streams that began before the time it is asked about", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    await plan(app, id("old-dropped"), oneStep);
    await tell(app, id("old-dropped"), { type: "CancelStream" });
    const old = [await historyOf(app, id("old-dropped")), await mergedAlone("old", app)];
    clock.advance(60_000);
    const histories = [...old, await mergedAlone("new", app)];

    expect(reportOf(histories)).toMatchObject({
      owner: { ...none, cancelled: 1, streams: 1 },
      mergedWithoutOwner: 2,
    });
    expect(reportOf(histories, InstantSchema.parse(30_000))).toMatchObject({
      owner: none,
      mergedWithoutOwner: 1,
    });
  });
});
