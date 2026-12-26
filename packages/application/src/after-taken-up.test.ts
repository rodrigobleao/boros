import { InstantSchema, MS_PER_MINUTE, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "./ports.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "./run.ts";
import { askStreamAfter, eventTypesOf, named, parksOf, waiting } from "./testing/after.ts";
import { handClock } from "./testing/clocks.ts";
import { FakeDisk } from "./testing/disk.ts";
import { NO_REPLAN_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "./testing/requests.ts";

const third = StreamIdSchema.parse("the-third");
const second = StreamIdSchema.parse("named-second");
const SHORT_BYTES = 3_500_000_000;
const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

async function cancelNamedAndParkWaiting(app: TestApplication): Promise<void> {
  await plan(app, named, oneStep);
  await askStreamAfter(app, waiting, [named]);
  await tell(app, named, cancel);
  await startReadyStreams(app);
  expect(await statusOf(app, waiting)).toMatchObject({ status: "parked", reason: "after_ended" });
}

function countTakenUp(types: readonly string[]): number {
  return types.filter((type) => type === "StreamResumed").length;
}

const isWorkOf = (id: StreamId) => (line: string) => line.split(" ").includes(id);

describe("a stream parked because one it names ended, once none that it names is parked", () => {
  it.each([
    { asked: "with its steps", status: "ready" },
    { asked: "with none", status: "queued" },
  ] as const)(
    "asked $asked, is taken up by boros in the next pass, waits as it did and starts no run",
    async ({ asked, status }) => {
      const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock() });
      app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
      await plan(app, named, oneStep);
      await askStreamAfter(app, waiting, [named], asked);
      const before = await statusOf(app, waiting);
      expect(before.status).toBe(status);
      await runUntilIdle(app);
      expect(await statusOf(app, named)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
      expect(await statusOf(app, waiting)).toMatchObject({ status: "parked", reason: "after_ended" });

      app.world.onGates = () => ({ kind: "passed" });
      await tell(app, named, resume);
      expect(await startReadyStreams(app)).toBe(1);

      expect((await statusOf(app, named)).status).toBe("running");
      expect(await statusOf(app, waiting)).toStrictEqual(before);
      const history = await historyOf(app, waiting);
      expect(history.slice(1).map(({ body, meta }) => [body.type, meta.actor.kind])).toEqual([
        ["StreamParked", "system"],
        ["StreamResumed", "system"],
      ]);
      expect(app.world.log.filter(isWorkOf(waiting))).toEqual([]);

      await runUntilIdle(app);
      expect((await statusOf(app, waiting)).status).toBe("merged");
      expect(countTakenUp(await eventTypesOf(app, waiting))).toBe(1);
    },
  );

  it("is taken up in one pass with the whole line of streams behind it, each after the one before", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await askStreamAfter(app, third, [waiting]);
    await tell(app, named, cancel);
    expect(await startReadyStreams(app)).toBe(0);
    for (const id of [waiting, third]) expect(await parksOf(app, id)).toHaveLength(1);

    await tell(app, named, resume);
    expect(await startReadyStreams(app)).toBe(1);

    for (const id of [waiting, third]) {
      expect(await eventTypesOf(app, id)).toEqual(["StreamPlanned", "StreamParked", "StreamResumed"]);
      expect((await statusOf(app, id)).status).toBe("ready");
    }
  });

  it("is taken up when the one it names is let into the trunk by its owner", async () => {
    const app = testApplication({ clock: handClock() });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await runUntilIdle(app);
    expect(await statusOf(app, named)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(await parksOf(app, waiting)).toHaveLength(1);

    await tell(app, named, { type: "AuthorizeStream" });
    expect(await startReadyStreams(app)).toBe(0);

    expect((await statusOf(app, named)).status).toBe("integrating");
    expect((await statusOf(app, waiting)).status).toBe("ready");
  });

  it("is taken up and started in one pass when the one it names was merged before any pass found it", async () => {
    const app = testApplication({ clock: handClock() });
    await cancelNamedAndParkWaiting(app);
    await app.store.transaction((tx) => tx.setOpen(waiting, false));
    await tell(app, named, resume);
    await runUntilIdle(app);
    expect((await statusOf(app, named)).status).toBe("merged");
    expect((await statusOf(app, waiting)).status).toBe("parked");
    await app.store.transaction((tx) => tx.setOpen(waiting, true));

    expect(await startReadyStreams(app)).toBe(1);

    expect((await eventTypesOf(app, waiting)).slice(1)).toEqual([
      "StreamParked",
      "StreamResumed",
      "RunStarted",
    ]);
  });

  it("is taken up also while the disk is under the floor, when nothing starts", async () => {
    const disk = new FakeDisk(SHORT_BYTES);
    const app = testApplication({ disk, clock: handClock() });
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    await tell(app, named, cancel);
    await runUntilIdle(app);
    expect(await parksOf(app, waiting)).toHaveLength(1);

    await tell(app, named, resume);
    await runUntilIdle(app);

    expect((await statusOf(app, named)).status).toBe("ready");
    expect((await statusOf(app, waiting)).status).toBe("ready");
  });

  it("is still revisited for a failure of its own after it was taken up twice so", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onRun = ({ workspace }) => {
      if (workspace.stream === waiting) throw new Error("The registry did not answer.");
      return { kind: "succeeded", summary: "done" };
    };
    const disk = new FakeDisk(SHORT_BYTES);
    const withNoRoom = { ...app, disk };
    await plan(app, named, oneStep);
    await askStreamAfter(app, waiting, [named]);
    for (const order of [cancel, resume, cancel, resume]) {
      await tell(app, named, order);
      await runUntilIdle(withNoRoom);
    }
    expect(countTakenUp(await eventTypesOf(app, waiting))).toBe(2);
    await runPastPauses(app, clock);
    expect(await statusOf(app, waiting)).toMatchObject({ status: "parked", reason: "effect_failed" });

    expect(await nextWake(app)).toBe(InstantSchema.parse(clock.now() + REVISIT_WAIT_MS));
  });
});

describe("a stream parked because one it names ended, while it is not to be taken up", () => {
  it("stays parked with its reason while another that it names is still parked, and is told nothing again", async () => {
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
    const app = testApplication({ store, clock: handClock() });
    await plan(app, named, oneStep);
    await plan(app, second, oneStep);
    await askStreamAfter(app, waiting, [named, second]);
    await tell(app, named, cancel);
    await tell(app, second, cancel);
    await startReadyStreams(app);
    const parked = await historyOf(app, waiting);
    expect(parked.at(-1)?.body).toMatchObject({ reason: "after_ended", cameAfter: named });

    await tell(app, named, resume);
    expect(await startReadyStreams({ ...app, store: noting })).toBe(1);
    expect(await startReadyStreams({ ...app, store: noting })).toBe(0);
    expect(told).toEqual([`StartWork ${named}`]);
    expect(await historyOf(app, waiting)).toStrictEqual(parked);

    await tell(app, second, resume);
    await startReadyStreams(app);
    expect((await statusOf(app, waiting)).status).toBe("ready");
  });

  it("stays cancelled when its owner cancelled it on top of that park", async () => {
    const app = testApplication({ clock: handClock() });
    await cancelNamedAndParkWaiting(app);
    await tell(app, waiting, cancel);

    await tell(app, named, resume);
    await runUntilIdle(app);

    expect((await statusOf(app, named)).status).toBe("merged");
    expect(await statusOf(app, waiting)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned", "StreamParked", "StreamParked"]);
  });
});
