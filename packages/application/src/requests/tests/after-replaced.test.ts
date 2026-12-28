import {
  InstantSchema,
  PolicySchema,
  type StreamId,
  StreamIdSchema,
  type StreamSnapshot,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DISK_LOOK_AGAIN_MS } from "../../installation/disk.ts";
import { type Log, logOf } from "../../log/log.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import {
  askStreamAfter,
  eventTypesOf,
  named,
  parksOf,
  replaceNameInAfterOf,
  waiting,
} from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { addNamedStreamsToSnapshots } from "../after.ts";

const again = StreamIdSchema.parse("named-again");
const atLast = StreamIdSchema.parse("named-at-last");
const other = StreamIdSchema.parse("named-beside-it");
const SHORT_BYTES = 3_500_000_000;
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

const parkedAfterCancelled = (cameAfter: StreamId) => ({
  type: "StreamParked",
  reason: "after_ended",
  detail: `The stream ${cameAfter}, which this one was to come after, was cancelled.`,
  cameAfter,
});

async function parkWaitingForCancelledNamed(
  app: TestApplication,
  names: StreamId[] = [named],
): Promise<void> {
  for (const name of names) await plan(app, name, oneStep);
  await askStreamAfter(app, waiting, names);
  for (const name of names) await tell(app, name, cancel);
  await startReadyStreams(app);
  expect(await parksOf(app, waiting)).toStrictEqual([parkedAfterCancelled(named)]);
}

describe("a stream that waited on one that was cancelled, once it is told the new name of that one", () => {
  it.each([
    { asked: "with its steps", status: "ready", starts: "RunStarted" },
    { asked: "with none", status: "queued", starts: "PlanningStarted" },
  ] as const)(
    "asked $asked, is taken up in the next pass with nothing spent, and starts only once the new one is merged",
    async ({ asked, status, starts }) => {
      const store = new MemoryStore();
      const app = testApplication({ store, clock: handClock() });
      await plan(app, named, oneStep);
      await askStreamAfter(app, waiting, [named], asked);
      const before = await statusOf(app, waiting);
      expect(before.status).toBe(status);
      await tell(app, named, cancel);
      await startReadyStreams(app);
      const parked = await statusOf(app, waiting);
      expect(parked).toMatchObject({ status: "parked", reason: "after_ended" });

      await plan(app, again, oneStep);
      expect(await replaceNameInAfterOf(app, waiting, named, again)).toMatchObject({ kind: "accepted" });
      expect(await statusOf(app, waiting)).toStrictEqual(parked);
      expect(await startReadyStreams(app)).toBe(1);

      expect((await statusOf(app, again)).status).toBe("running");
      expect(await statusOf(app, waiting)).toStrictEqual(before);
      const waited = ["StreamParked", "AfterReplaced", "StreamResumed"];
      expect((await eventTypesOf(app, waiting)).slice(1)).toEqual(waited);

      await runUntilIdle(app);
      expect((await statusOf(app, waiting)).status).toBe("merged");
      const recorded = store.allEvents().map(({ meta, body }) => `${meta.stream} ${body.type}`);
      const entry = recorded.indexOf(`${again} StreamMerged`);
      expect(entry).toBeGreaterThan(0);
      expect(recorded.indexOf(`${waiting} ${starts}`)).toBeGreaterThan(entry);
    },
  );

  it("waits on the last of two names given in a row, and not on the one between them", async () => {
    const app = testApplication({ clock: handClock() });
    await parkWaitingForCancelledNamed(app);
    await plan(app, again, oneStep);
    await tell(app, again, cancel);
    await plan(app, atLast, oneStep);

    await replaceNameInAfterOf(app, waiting, named, again);
    await replaceNameInAfterOf(app, waiting, again, atLast);
    expect(await startReadyStreams(app)).toBe(1);

    expect((await statusOf(app, atLast)).status).toBe("running");
    expect((await statusOf(app, waiting)).status).toBe("ready");
    await runUntilIdle(app);
    expect((await statusOf(app, waiting)).status).toBe("merged");
  });

  it("is parked again, with no second notice, naming the new one when that one has ended too", async () => {
    const app = testApplication({ clock: handClock() });
    await parkWaitingForCancelledNamed(app);
    await runUntilIdle(app);
    await plan(app, again, oneStep);
    await tell(app, again, cancel);

    await replaceNameInAfterOf(app, waiting, named, again);
    await runUntilIdle(app);

    expect(await parksOf(app, waiting)).toStrictEqual([
      parkedAfterCancelled(named),
      parkedAfterCancelled(again),
    ]);
    const settled = await historyOf(app, waiting);
    await runUntilIdle(app);
    expect(await historyOf(app, waiting)).toStrictEqual(settled);
    expect(app.world.notices.filter(({ stream }) => stream === waiting)).toHaveLength(1);
  });

  it("stays parked, naming the other, while another that it names has ended", async () => {
    const app = testApplication({ clock: handClock() });
    await parkWaitingForCancelledNamed(app, [named, other]);
    await plan(app, again, oneStep);

    await replaceNameInAfterOf(app, waiting, named, again);
    await startReadyStreams(app);

    expect((await parksOf(app, waiting)).slice(1)).toStrictEqual([parkedAfterCancelled(other)]);
  });

  it("waits on the new one with no park at all when it is told before any pass found the end", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await plan(app, again, oneStep);

    await replaceNameInAfterOf(app, waiting, named, again);
    expect(await startReadyStreams(app)).toBe(1);

    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned", "AfterReplaced"]);
  });

  it("wakes the work for its start when the new one is merged and only the disk holds it back", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await parkWaitingForCancelledNamed(app);
    await plan(app, again, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, again)).status).toBe("merged");

    await replaceNameInAfterOf(app, waiting, named, again);
    const seen = await runUntilIdle({ ...app, disk: new FakeDisk(SHORT_BYTES) });

    expect((await statusOf(app, waiting)).status).toBe("ready");
    expect(await nextWake(app, undefined, seen)).toBe(InstantSchema.parse(clock.now() + DISK_LOOK_AGAIN_MS));
  });

  it("tells its end as of the park also when the name was replaced before the notice went out", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await parkWaitingForCancelledNamed(app, [named, other]);
    const [parkedAt] = (await historyOf(app, waiting)).slice(-1).map(({ meta }) => meta.occurredAt);

    clock.advance(500);
    await plan(app, again, oneStep);
    await replaceNameInAfterOf(app, waiting, other, again);
    await runUntilIdle(app);

    expect(app.world.notices.filter(({ stream }) => stream === waiting)).toMatchObject([{ at: parkedAt }]);
  });
});

describe("a stream that waits on a younger one, which waits on another", () => {
  async function askWaitingAfterYounger(app: TestApplication): Promise<void> {
    await plan(app, other, oneStep);
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await askStreamAfter(app, again, [other]);
    await replaceNameInAfterOf(app, waiting, named, again);
  }

  it("is parked in the pass that parks the younger, and taken up in the pass that takes the younger up", async () => {
    const app = testApplication({ clock: handClock() });
    await askWaitingAfterYounger(app);
    await tell(app, other, cancel);
    expect(await startReadyStreams(app)).toBe(0);

    expect(await parksOf(app, again)).toStrictEqual([parkedAfterCancelled(other)]);
    expect(await parksOf(app, waiting)).toStrictEqual([
      {
        type: "StreamParked",
        reason: "after_ended",
        detail:
          "The stream named-again, which this one was to come after, is parked. The first of its chain, the stream named-beside-it, was cancelled.",
        cameAfter: again,
        chainRoot: other,
      },
    ]);

    await tell(app, other, resume);
    expect(await startReadyStreams(app)).toBe(1);

    expect(await eventTypesOf(app, again)).toEqual(["StreamPlanned", "StreamParked", "StreamResumed"]);
    expect((await eventTypesOf(app, waiting)).slice(1)).toEqual([
      "AfterReplaced",
      "StreamParked",
      "StreamResumed",
    ]);
    for (const id of [again, waiting]) expect((await statusOf(app, id)).status).toBe("ready");
  });

  it("leaves the only free place to the oldest that may start, and not to the younger that it waits on", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const app = testApplication({ policy, clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await plan(app, other, oneStep);
    await plan(app, again, oneStep);
    await replaceNameInAfterOf(app, waiting, named, again);

    expect(await startReadyStreams(app)).toBe(1);

    expect((await statusOf(app, other)).status).toBe("running");
    expect((await statusOf(app, again)).status).toBe("ready");
  });
});

describe("a stream told to come after a name that it names already", () => {
  it("waits on that one once", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await plan(app, other, oneStep);
    await askStreamAfter(app, waiting, [named, other]);
    await replaceNameInAfterOf(app, waiting, named, other);

    const seen = await app.store.transaction(async (tx) => {
      const open: (StreamSnapshot & Log)[] = [{ id: waiting, ...(await logOf(tx, waiting)) }];
      return addNamedStreamsToSnapshots(tx, open, app.policy);
    });

    expect(seen.map(({ after }) => after?.map(({ id }) => id))).toEqual([[other]]);
  });
});

describe("two streams told to come after each other", () => {
  it("end the pass that finds each parked for the other, and the passes after it record nothing more", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, other, oneStep);
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [other, named]);
    await askStreamAfter(app, again, [waiting]);
    await tell(app, other, cancel);
    await replaceNameInAfterOf(app, waiting, named, again);
    await startReadyStreams(app);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toMatchObject([{ cameAfter: other }]);
    expect(await parksOf(app, again)).toMatchObject([{ cameAfter: waiting, chainRoot: other }]);

    await tell(app, other, resume);
    await startReadyStreams(app);
    await startReadyStreams(app);

    const settled = [await historyOf(app, waiting), await historyOf(app, again)];
    expect((await parksOf(app, waiting)).at(-1)).toMatchObject({ cameAfter: again });
    expect((await parksOf(app, again)).at(-1)).toMatchObject({ cameAfter: waiting });
    await startReadyStreams(app);
    expect([await historyOf(app, waiting), await historyOf(app, again)]).toStrictEqual(settled);
  });
});
