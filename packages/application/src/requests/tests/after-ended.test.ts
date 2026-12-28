import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryOver } from "../../service/front.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { askStreamAfter, eventTypesOf, named, parksOf, waiting } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import {
  NO_REPLAN_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil, WHY_TOO_LONG } from "../../testing/unreadable.ts";

const third = StreamIdSchema.parse("the-third");
const fourth = StreamIdSchema.parse("the-fourth");
const SHORT_BYTES = 3_500_000_000;
const ROOMY_BYTES = 6_000_000_000;
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

const withReviewer = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  routes: { ...NO_REPLAN_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

const PARKED_WORDS = "The stream named-first, which this one was to come after, is parked.";
const CANCELLED_WORDS = "The stream named-first, which this one was to come after, was cancelled.";

const parkedAfterNamed = (detail: string) => ({
  type: "StreamParked",
  reason: "after_ended",
  detail,
  cameAfter: named,
});

function refuseGatesOfNamed(app: TestApplication): void {
  app.world.onGates = ({ workspace }) =>
    workspace.stream === named ? { kind: "failed", gate: "tests", detail: "1 failed" } : { kind: "passed" };
}

const ENDINGS = [
  {
    how: "was parked for good",
    end: async (app: TestApplication) => refuseGatesOfNamed(app),
    reason: "attempts_exhausted",
    detail: PARKED_WORDS,
  },
  {
    how: "was cancelled",
    end: async (app: TestApplication) => {
      await tell(app, named, cancel);
    },
    reason: "cancelled",
    detail: CANCELLED_WORDS,
  },
  {
    how: "ended above what its request lets in",
    end: async (app: TestApplication) => {
      app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    },
    reason: "needs_authorization",
    detail:
      "The stream named-first, which this one was to come after, ended above the tier that its request lets into the trunk.",
  },
  {
    how: "has a log that cannot be read",
    end: (app: TestApplication) => spoil(app.store, named),
    reason: "review_not_converging",
    detail: "The stream named-first, which this one was to come after, has a log that cannot be read.",
  },
];

describe("a stream that names another, when the other ends anywhere but the trunk", () => {
  it.each(ENDINGS)(
    "is parked in the pass in which the other $how, with nothing in between, and never starts",
    async ({ end, reason, detail }) => {
      const store = new MemoryStore();
      const app = testApplication({ store, policy: withReviewer, clock: handClock() });
      await plan(app, named, oneStep);
      await askStreamAfter(app, waiting, [named], "with none");
      await end(app);

      await runUntilIdle(app);

      const lastTwo = store.allEvents().slice(-2);
      expect(lastTwo.map(({ meta }) => meta.stream)).toEqual([named, waiting]);
      expect(lastTwo[0]?.body).toMatchObject({ type: "StreamParked", reason });
      expect(lastTwo[1]?.body).toStrictEqual(parkedAfterNamed(detail));
      expect(lastTwo[1]?.meta.actor).toEqual({ kind: "system" });
      expect(await eventTypesOf(app, waiting)).toEqual(["StreamOpened", "StreamParked"]);
      expect(app.world.notices.filter(({ stream }) => stream === waiting)).toMatchObject([
        { ending: "parked", reason: "after_ended" },
      ]);
      expect(await nextWake(app)).toBeUndefined();
    },
  );

  it("is parked while the work of a stream beside it goes on, and does not wait for that one to end", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock() });
    refuseGatesOfNamed(app);
    let parksSeenByTheThird: unknown[] = [];
    app.world.onRun = async ({ workspace }) => {
      if (workspace.stream === third) {
        await until(async () => (await parksOf(app, waiting)).length > 0);
        parksSeenByTheThird = await parksOf(app, waiting);
      }
      return { kind: "succeeded", summary: "done" };
    };
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await plan(app, third, oneStep);

    await runUntilIdle(app);

    expect(parksSeenByTheThird).toStrictEqual([parkedAfterNamed(PARKED_WORDS)]);
    expect((await statusOf(app, third)).status).toBe("merged");
  });

  it("parks in one pass a whole line of streams, each after the one before, and starts none of them", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await askStreamAfter(app, third, [waiting]);
    await plan(app, fourth, oneStep);
    await tell(app, named, cancel);

    expect(await startReadyStreams(app)).toBe(1);

    expect(await parksOf(app, waiting)).toStrictEqual([parkedAfterNamed(CANCELLED_WORDS)]);
    expect(await parksOf(app, third)).toStrictEqual([
      {
        type: "StreamParked",
        reason: "after_ended",
        detail:
          "The stream waits-for-it, which this one was to come after, is parked. The first of its chain, the stream named-first, was cancelled.",
        cameAfter: waiting,
        chainRoot: named,
      },
    ]);
    expect((await statusOf(app, fourth)).status).toBe("running");
  });

  it("tells of the log that cannot be read also when the other had ended and is no longer open", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles, clock: handClock() });
    await plan(app, named, oneStep);
    await runUntilIdle(app);
    const events = (await historyOf(app, named)).length;
    await spoil(app.store, named);
    await app.store.transaction((tx) => tx.setOpen(named, false));
    await askStreamAfter(app, waiting, [named]);

    await startReadyStreams(app);

    expect(troubles.told).toEqual([
      {
        about: "the log of the stream named-first",
        wrong: [`The event ${events + 1} of the stream named-first cannot be read. ${WHY_TOO_LONG}`],
      },
    ]);
  });

  it("is parked again when its owner takes it up while the other is still ended, and starts once the other is merged", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await runUntilIdle(app);

    await tell(app, waiting, { type: "ResumeStream" });
    expect((await statusOf(app, waiting)).status).toBe("ready");
    await runUntilIdle(app);
    const park = parkedAfterNamed(CANCELLED_WORDS);
    expect(await parksOf(app, waiting)).toStrictEqual([park, park]);
    expect(app.world.notices.filter(({ stream }) => stream === waiting)).toHaveLength(2);

    await tell(app, named, { type: "ResumeStream" });
    await tell(app, waiting, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, waiting)).status).toBe("merged");
    expect(await parksOf(app, waiting)).toHaveLength(2);
  });

  it("is among the stopped of the summary, with its reason and the words that name the other", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await runUntilIdle(app);

    const { stopped } = await summaryOver(app, TEST_PROJECT, 1);

    expect(stopped.find(({ stream }) => stream === waiting)).toStrictEqual({
      stream: waiting,
      intent: "Sell maps",
      reason: "after_ended",
      detail: CANCELLED_WORDS,
      at: InstantSchema.parse(5_000),
    });
  });
});

describe("a stream that names another, while the disk is under the floor", () => {
  it("is parked all the same when the other ended, and no stream starts before there is room", async () => {
    const disk = new FakeDisk(SHORT_BYTES);
    const app = testApplication({ disk, clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await plan(app, third, oneStep);
    await tell(app, named, cancel);

    await runUntilIdle(app);

    expect(await parksOf(app, waiting)).toStrictEqual([parkedAfterNamed(CANCELLED_WORDS)]);
    expect(await eventTypesOf(app, third)).toEqual(["StreamPlanned"]);
    disk.free = ROOMY_BYTES;
    await runUntilIdle(app);
    expect((await statusOf(app, third)).status).toBe("merged");
  });

  it("is not counted as held back by the disk while it waits: the work wakes for the other alone", async () => {
    const disk = new FakeDisk(ROOMY_BYTES);
    const clock = handClock();
    const app = testApplication({ disk, clock });
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await runPastPauses(app, clock);
    disk.free = SHORT_BYTES;

    const seen = await runUntilIdle(app);

    expect(seen.kind).toBe("short");
    expect((await statusOf(app, waiting)).status).toBe("ready");
    expect(await nextWake(app, undefined, seen)).toBe(clock.now() + 10 * MS_PER_MINUTE);
  });
});
