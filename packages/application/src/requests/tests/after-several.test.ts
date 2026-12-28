import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { logOf } from "../../log/log.ts";
import type { WorkStore } from "../../ports.ts";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { askStreamAfter, eventTypesOf, named, parksOf, waiting } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { stored } from "../../testing/stored.ts";
import { parkOrResumeStreamsNamingOthers } from "../after.ts";

const second = StreamIdSchema.parse("named-second");
const root = StreamIdSchema.parse("named-by-the-second");
const NO_ROOM_BYTES = 0;
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

const namesCancelledFirst = {
  type: "StreamParked",
  reason: "after_ended",
  detail: "The stream named-first, which this one was to come after, was cancelled.",
  cameAfter: named,
};
const namesParkedSecond = {
  type: "StreamParked",
  reason: "after_ended",
  detail:
    "The stream named-second, which this one was to come after, is parked. The first of its chain, the stream named-by-the-second, was cancelled.",
  cameAfter: second,
  chainRoot: root,
};

function applicationWhereNothingStarts() {
  const store = new MemoryStore();
  const told: string[] = [];
  const noting: WorkStore = {
    close: () => store.close(),
    transaction: (work) =>
      store.transaction((tx) =>
        work({
          ...tx,
          recordCommand: (command) => {
            told.push(`${command.type} ${command.stream}`);
            return tx.recordCommand(command);
          },
        }),
      ),
  };
  const app = testApplication({ store: noting, disk: new FakeDisk(NO_ROOM_BYTES), clock: handClock() });
  return { app, told };
}

async function askAfterFirstAndSecond(
  app: TestApplication,
  asked: "with its steps" | "with none" = "with its steps",
): Promise<void> {
  await plan(app, named, oneStep);
  await plan(app, root, oneStep);
  await askStreamAfter(app, second, [root]);
  await askStreamAfter(app, waiting, [named, second], asked);
}

describe("a stream that names several, parked because one of them ended", () => {
  it.each([
    { asked: "with its steps", status: "ready" },
    { asked: "with none", status: "queued" },
  ] as const)(
    "asked $asked, names the one still parked once the one it named is resumed, and waits as it did once both are",
    async ({ asked, status }) => {
      const { app, told } = applicationWhereNothingStarts();
      await askAfterFirstAndSecond(app, asked);
      const before = await statusOf(app, waiting);
      expect(before.status).toBe(status);
      await tell(app, named, cancel);
      await tell(app, root, cancel);
      await runUntilIdle(app);
      expect(await parksOf(app, waiting)).toStrictEqual([namesCancelledFirst]);

      await tell(app, named, resume);
      await runUntilIdle(app);

      const parks = [namesCancelledFirst, namesParkedSecond];
      expect(await parksOf(app, waiting)).toStrictEqual(parks);
      expect(await statusOf(app, waiting)).toStrictEqual({
        status: "parked",
        reason: "after_ended",
        detail: namesParkedSecond.detail,
        at: before,
      });
      const history = await historyOf(app, waiting);
      expect(history.at(-1)?.meta.actor).toEqual({ kind: "system" });

      told.length = 0;
      await runUntilIdle(app);
      expect(told).toEqual([]);
      expect(await historyOf(app, waiting)).toStrictEqual(history);

      await tell(app, root, resume);
      await runUntilIdle(app);
      expect(await statusOf(app, waiting)).toStrictEqual(before);
      expect((await eventTypesOf(app, waiting)).slice(1)).toEqual([
        "StreamParked",
        "StreamParked",
        "StreamResumed",
      ]);
      const notices = app.world.notices.filter(({ stream }) => stream === waiting);
      expect(notices).toMatchObject([{ ending: "parked", reason: "after_ended" }]);
    },
  );

  it("names the one still parked in the pass that starts the one it named", async () => {
    const app = testApplication({ clock: handClock() });
    await askAfterFirstAndSecond(app);
    await tell(app, named, cancel);
    await tell(app, root, cancel);
    expect(await startReadyStreams(app)).toBe(0);

    await tell(app, named, resume);
    expect(await startReadyStreams(app)).toBe(1);

    expect((await statusOf(app, named)).status).toBe("running");
    expect(await parksOf(app, waiting)).toStrictEqual([namesCancelledFirst, namesParkedSecond]);
  });

  it("tells its end as of the first park when it came to name the other before the notice went out", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await askAfterFirstAndSecond(app);
    await tell(app, named, cancel);
    await tell(app, root, cancel);
    await startReadyStreams(app);
    const parkedAt = clock.now();

    clock.advance(500);
    await tell(app, named, resume);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toStrictEqual([namesCancelledFirst, namesParkedSecond]);
    await runUntilIdle(app);

    const notices = app.world.notices.filter(({ stream }) => stream === waiting);
    expect(notices).toMatchObject([{ ending: "parked", reason: "after_ended", at: parkedAt }]);
  });

  it("goes on naming the one it named first while nothing is resumed, and is told nothing again", async () => {
    const { app, told } = applicationWhereNothingStarts();
    await askAfterFirstAndSecond(app);
    await tell(app, named, cancel);
    await tell(app, root, cancel);
    await runUntilIdle(app);
    const parked = await historyOf(app, waiting);
    expect(await parksOf(app, waiting)).toStrictEqual([namesCancelledFirst]);

    told.length = 0;
    await runUntilIdle(app);
    await runUntilIdle(app);

    expect(told).toEqual([]);
    expect(await historyOf(app, waiting)).toStrictEqual(parked);
  });

  it("goes by the last park of its log also when another event follows that park", async () => {
    const { app } = applicationWhereNothingStarts();
    await askAfterFirstAndSecond(app);
    await tell(app, named, cancel);
    await runUntilIdle(app);
    const parked = await historyOf(app, waiting);
    const state = await statusOf(app, waiting);
    const record = { address: "https://forge.test/shop/pull/7", number: 7 };
    const followed = [
      ...parked,
      stored(waiting, parked.length + 1, 2_000, { type: "ChangeRecorded", record }),
    ];
    const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };

    await app.store.transaction(async (tx) => {
      const others = [named, second].map(async (id) => ({ id, origin, ...(await logOf(tx, id)) }));
      const open = [...(await Promise.all(others)), { id: waiting, origin, state, history: followed }];
      await parkOrResumeStreamsNamingOthers(app, tx, open);
    });

    expect(await historyOf(app, waiting)).toStrictEqual(parked);
  });

  it("goes on naming the one that ended first also when its request names the other before it", async () => {
    const { app } = applicationWhereNothingStarts();
    await askAfterFirstAndSecond(app);
    await tell(app, root, cancel);
    await runUntilIdle(app);
    expect(await parksOf(app, waiting)).toStrictEqual([namesParkedSecond]);

    await tell(app, named, cancel);
    await runUntilIdle(app);
    expect(await parksOf(app, waiting)).toStrictEqual([namesParkedSecond]);

    await tell(app, root, resume);
    await runUntilIdle(app);
    expect(await parksOf(app, waiting)).toStrictEqual([namesParkedSecond, namesCancelledFirst]);
  });
});
