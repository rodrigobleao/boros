import { EffectIdSchema, MS_PER_DAY, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "./ports.ts";
import { REMOVING_AT_ONCE_STREAMS, removeEnded } from "./remove-ended.ts";
import { runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { type FakeEnding, TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryLeftovers } from "./testing/memory-leftovers.ts";
import { historyOf, oneStep, open, plan, statusOf, tell, until } from "./testing/requests.ts";

const done = StreamIdSchema.parse("done");
const cut = StreamIdSchema.parse("cut-short");
const dropped = StreamIdSchema.parse("dropped");
const held = StreamIdSchema.parse("held");
const back = StreamIdSchema.parse("back");
const waiting = StreamIdSchema.parse("waiting");
const going = StreamIdSchema.parse("going");
const ready = StreamIdSchema.parse("ready");
const all = [cut, back, done, dropped, held, going, waiting, ready];
/** The streams that ended: cancelled while it ran, in the trunk, and cancelled while it waited to be let in. */
const ended = [cut, done, dropped];

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const succeeded: FakeEnding = { kind: "succeeded", summary: "done" };
const DAYS = TEST_POLICY.evidence.removeAfterDays;
/** A change of a file of secrets, which the policy of the tests lets into the trunk only when someone says so. */
const SECRET = ".env.production";

/** Leftovers that refuse to remove those of some streams, as a folder that is held by another program. */
class Refusing extends MemoryLeftovers {
  readonly refused = new Set<StreamId>();

  override async remove(stream: StreamId, afterDays: number): Promise<void> {
    if (this.refused.has(stream)) throw new Error("A folder is held by another program.");
    await super.remove(stream, afterDays);
  }
}

/**
 * An application whose project has a stream of each kind, all of which left something on the disk
 * and had their last event at the same instant, exactly the days of the policy ago. One was cancelled
 * while its run worked, and one was cancelled so and taken up again, and waits to be let in. One is in
 * the trunk, one was cancelled while it waited to be let in, and one waits. One is under way, one is
 * queued, and one is planned and its run is still to start.
 */
async function staged(policy = TEST_POLICY) {
  const clock = handClock();
  const leftovers = new Refusing();
  const app = testApplication({ clock, policy, leftovers });
  const { world } = app;
  const stopping = new Set([cut, back]);
  world.onRun = (request) =>
    stopping.has(request.run.stream) ? new Promise<FakeEnding>(() => {}) : succeeded;
  world.onChange = (stream) => ({ paths: [stream === done ? "src/model.ts" : SECRET], lines: 1 });
  await plan(app, cut, oneStep);
  await plan(app, back, oneStep);
  const working = runUntilIdle(app);
  await until(() => world.requests.length === 2);
  await tell(app, cut, cancel);
  await tell(app, back, cancel);
  await working;
  world.onRun = () => succeeded;
  await tell(app, back, { type: "ResumeStream" });
  await plan(app, done, oneStep);
  await plan(app, dropped, oneStep);
  await runUntilIdle(app);
  await tell(app, dropped, cancel);
  await plan(app, held, oneStep);
  await runUntilIdle(app);
  // Its run works for as long as the test, which leaves it so.
  world.onRun = () => new Promise<FakeEnding>(() => {});
  await plan(app, going, oneStep);
  void runUntilIdle(app);
  await until(() => world.requests.some((request) => request.run.stream === going));
  await open(app, waiting);
  // Planned, and its run not started.
  await plan(app, ready, oneStep);
  for (const stream of all) leftovers.left.add(stream);
  clock.advance(DAYS * MS_PER_DAY);
  return { app, world, clock, policy, leftovers };
}

/** The streams whose leftovers are gone, and recorded so. */
const removedIn = (leftovers: MemoryLeftovers) =>
  all.filter((stream) => !leftovers.left.has(stream) && leftovers.removals.has(stream));

async function logsOf(app: Parameters<typeof historyOf>[0]): Promise<StoredEvent[][]> {
  return Promise.all(all.map((stream) => historyOf(app, stream)));
}

describe("what the streams of a project left on the disk", () => {
  it("is staged with a stream of each kind", async () => {
    const { app } = await staged();
    expect((await statusOf(app, done)).status).toBe("merged");
    expect(await statusOf(app, cut)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await statusOf(app, dropped)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      cancelledFrom: "needs_authorization",
    });
    expect(await statusOf(app, held)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(await statusOf(app, back)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect((await statusOf(app, going)).status).toBe("running");
    expect((await statusOf(app, waiting)).status).toBe("queued");
    expect((await statusOf(app, ready)).status).toBe("ready");
  });

  it("is kept for the days of the policy, and then removed for the streams that ended, and for no other", async () => {
    const { app, clock, leftovers } = await staged();
    const before = await logsOf(app);
    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: [],
      kept: [],
      problems: [],
      more: false,
    });
    expect(removedIn(leftovers)).toEqual([]);

    clock.advance(1);
    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: ended,
      kept: [],
      problems: [],
      more: false,
    });
    expect(removedIn(leftovers)).toEqual(ended);
    expect([...leftovers.removals.values()]).toEqual([DAYS, DAYS, DAYS]);
    expect(await logsOf(app)).toEqual(before);
  });

  it("is never asked to be removed again once it was, nor ever for the streams that did not end, however long after", async () => {
    const { app, clock, leftovers } = await staged();
    clock.advance(1);
    await removeEnded(app, TEST_PROJECT);
    // A removal that was asked would be refused, and said.
    for (const stream of ended) leftovers.refused.add(stream);
    clock.advance(365 * MS_PER_DAY);

    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: [],
      kept: [],
      problems: [],
      more: false,
    });
    expect([...leftovers.left]).toEqual([back, held, going, waiting, ready]);
  });

  it("is removed whole where a removal was cut short, before or after it moved anything, with the days of its record", async () => {
    const { app, clock, leftovers } = await staged();
    clock.advance(1);
    // Each was recorded as removed by a boros that died then: one before it moved anything, one after.
    leftovers.removals.set(done, 7);
    leftovers.removals.set(cut, 7);
    leftovers.left.delete(cut);
    leftovers.aside.add(cut);

    expect((await removeEnded(app, TEST_PROJECT)).removed).toEqual(ended);
    expect(removedIn(leftovers)).toEqual(ended);
    expect([...leftovers.aside]).toEqual([]);
    expect([...leftovers.removals.values()]).toEqual([7, 7, DAYS]);
    expect((await removeEnded(app, TEST_PROJECT)).removed).toEqual([]);
  });

  it("is never removed when the policy says zero days", async () => {
    const zero = PolicySchema.parse({ ...TEST_POLICY, evidence: { removeAfterDays: 0 } });
    const { app, clock, leftovers } = await staged(zero);
    clock.advance(365 * MS_PER_DAY);

    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: [],
      kept: [],
      problems: [],
      more: false,
    });
    expect(removedIn(leftovers)).toEqual([]);
  });

  it("is removed sooner or later as the policy says, which the record keeps", async () => {
    const aDay = PolicySchema.parse({ ...TEST_POLICY, evidence: { removeAfterDays: 1 } });
    const { app, leftovers } = await staged(aDay);

    expect((await removeEnded(app, TEST_PROJECT)).removed).toEqual(ended);
    expect([...leftovers.removals.values()]).toEqual([1, 1, 1]);
  });

  it("is kept where work of the stream is still under way, which is said", async () => {
    const { app, world, clock, leftovers } = await staged();
    clock.advance(1);
    world.left = [{ kind: "gates", ref: { stream: cut, id: EffectIdSchema.parse("left-behind") } }];

    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: [done, dropped],
      kept: [cut],
      problems: ["What the stream cut-short left was not removed: work of the stream is still under way."],
      more: false,
    });
    expect(removedIn(leftovers)).toEqual([done, dropped]);
    world.left = [];
    expect((await removeEnded(app, TEST_PROJECT)).removed).toEqual([cut]);
  });

  it("is kept where it could not be removed, which is said and keeps no other", async () => {
    const { app, clock, leftovers } = await staged();
    clock.advance(1);
    leftovers.refused.add(cut);

    expect(await removeEnded(app, TEST_PROJECT)).toEqual({
      removed: [done, dropped],
      kept: [cut],
      problems: ["What the stream cut-short left was not removed. A folder is held by another program."],
      more: false,
    });
    expect(removedIn(leftovers)).toEqual([done, dropped]);
  });

  it("is not tried for the streams left out, which an earlier call of the pass tried", async () => {
    const { app, clock, leftovers } = await staged();
    clock.advance(1);

    expect((await removeEnded(app, TEST_PROJECT, new Set([cut]))).removed).toEqual([done, dropped]);
    expect(removedIn(leftovers)).toEqual([done, dropped]);
  });
});

describe("the streams that ended long ago, more than are removed at once", () => {
  const many = Array.from({ length: 2 * REMOVING_AT_ONCE_STREAMS }, (_, index) =>
    StreamIdSchema.parse(`merged-${index + 1}`),
  );

  it("lose what they left a few at a time, in the order they were made, and each call says whether some are left", async () => {
    expect(REMOVING_AT_ONCE_STREAMS).toBe(5);
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onRun = () => succeeded;
    for (const stream of many) await plan(app, stream, oneStep);
    await runUntilIdle(app);
    for (const stream of many) app.leftovers.left.add(stream);
    clock.advance(DAYS * MS_PER_DAY + 1);

    const first = await removeEnded(app, TEST_PROJECT);
    expect(first).toEqual({ removed: many.slice(0, 5), kept: [], problems: [], more: true });
    expect([...app.leftovers.left]).toEqual(many.slice(5));
    const second = await removeEnded(app, TEST_PROJECT);
    // Exactly as many as are removed at once were left: none are left after them.
    expect(second).toEqual({ removed: many.slice(5), kept: [], problems: [], more: false });
    expect([...app.leftovers.left]).toEqual([]);
  });
});

describe("a boros that dies while it removes what the streams of a project left", () => {
  it("makes one call outside for each stream that is due", async () => {
    const { app, clock } = await staged();
    clock.advance(1);
    expect(await callsIn(app, (living) => removeEnded(living, TEST_PROJECT))).toBe(3);
  });

  it.each(everyDeath(3))(
    "at call $atCall, $moment it, loses nothing: the next call removes what is left, and the log is as it was",
    async (death) => {
      const { app, world, clock, policy, leftovers } = await staged();
      const before = await logsOf(app);
      clock.advance(1);
      const dying = mortal(app, death);
      void removeEnded(dying.app, TEST_PROJECT);
      await dying.died;
      await dying.atRest();

      const next = testApplication({ store: app.store, world, clock, policy, ids: app.ids, leftovers });
      const already = death.atCall - (death.moment === "after" ? 0 : 1);
      expect((await removeEnded(next, TEST_PROJECT)).removed).toEqual(ended.slice(already));
      expect(removedIn(leftovers)).toEqual(ended);
      expect([...leftovers.left]).toEqual([back, held, going, waiting, ready]);
      expect(await removeEnded(next, TEST_PROJECT)).toEqual({
        removed: [],
        kept: [],
        problems: [],
        more: false,
      });
      expect(await logsOf(next)).toEqual(before);
    },
  );
});
