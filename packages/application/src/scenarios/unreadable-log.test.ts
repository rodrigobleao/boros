import { MS_PER_DAY, StreamEventSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { stopStrays } from "../agent/work.ts";
import { logOf, refusalOf, UnreadableLog, whyNoEvent } from "../log/log.ts";
import { streamOf, streamsOf } from "../service/front.ts";
import { takeIn } from "../service/inbox.ts";
import { nextWake, revisitStopped, runUntilIdle, startReadyStreams } from "../service/run.ts";
import { releaseStranded } from "../service/stranded.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../testing/inbox.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";
import { spoil, TOO_LONG, WHY_TOO_LONG } from "../testing/unreadable.ts";
import { zodSays } from "../testing/zod-says.ts";

const other = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");

/** What is said of the first stream once its second event cannot be read, and what it is said about. */
const ABOUT = "the log of the stream stream-1";
const SAID = `The event 2 of the stream stream-1 cannot be read. ${WHY_TOO_LONG}`;
const TROUBLE = { about: ABOUT, wrong: [SAID] };

/** An application that writes down its troubles, for a test to read them. */
function listening(): { app: TestApplication; told: RecordedTroubles["told"] } {
  const troubles = new RecordedTroubles();
  return { app: testApplication({ troubles }), told: troubles.told };
}

/** How many events the store holds of a stream, whether or not they can be read. */
function rowsOf(app: TestApplication, id: string): number {
  if (!(app.store instanceof MemoryStore))
    throw new Error("These cases count the rows of a store in memory.");
  return app.store.allEvents().filter((event) => event.meta.stream === id).length;
}

describe("the log of a stream, read so that it stops no other", () => {
  it("gives the events and their state when every event is read, and tells that nothing is wrong with the log", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({});
    await plan(app, stream, oneStep);

    const log = await app.store.transaction((tx) => logOf(tx, stream, troubles));

    expect(log.history).toEqual(await historyOf(app, stream));
    expect(log.state).toMatchObject({ status: "ready", step: 0 });
    expect(troubles.told).toEqual([]);
    expect(troubles.ofLogsThatRead).toEqual([{ about: ABOUT, wrong: [] }]);
    expect(troubles.kindOfEachSubject.get(ABOUT)).toBe("lasting");
  });

  it("gives the events before the one that cannot be read, and the state of a log that makes no sense", async () => {
    const { app, told } = listening();
    await plan(app, stream, oneStep);
    const before = await historyOf(app, stream);
    await spoil(app.store, stream);

    const log = await app.store.transaction((tx) => logOf(tx, stream, app.troubles));

    expect(log).toEqual({
      history: before,
      state: { status: "inconsistent", event: undefined, previous: "ready" },
    });
    expect(told).toEqual([TROUBLE]);
  });

  it("reads it the same where there is nobody to tell", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await spoil(app.store, stream);

    const log = await app.store.transaction((tx) => logOf(tx, stream));

    expect(log.state.status).toBe("inconsistent");
  });

  it("throws any other failure of the store as it is, and tells nothing of it", async () => {
    const troubles = new RecordedTroubles();
    const full = new Error("The disk is full.");
    const failing = {
      eventsOf: () => {
        throw full;
      },
    };

    await expect(logOf(failing, stream, troubles)).rejects.toBe(full);
    expect(troubles.told).toEqual([]);
  });

  it("says why a value is no event: the kind it says it is of, the field, and what is wrong with it", () => {
    expect(whyNoEvent({ type: "StreamResumed" })).toBeUndefined();
    expect(whyNoEvent(TOO_LONG)).toBe(WHY_TOO_LONG);
    expect(whyNoEvent(undefined)).toBe(`Its body is refused: ${zodSays(StreamEventSchema, undefined)}`);
    const kindless = { reason: "cancelled" };
    expect(whyNoEvent(kindless)).toBe(
      `Its body is refused: type: ${zodSays(StreamEventSchema, kindless, "type")}`,
    );
  });

  it("names the part of a row that a schema refuses, and every field that is wrong in it", () => {
    const RowSchema = z.object({ name: z.string().max(2), size: z.number() });
    const row = { name: "abc", size: "big" };
    expect(refusalOf("row", RowSchema, row)).toBe(
      `Its row is refused: name: ${zodSays(RowSchema, row, "name")}; size: ${zodSays(RowSchema, row, "size")}`,
    );
    expect(refusalOf("row", RowSchema, { name: "ab", size: 1 })).toBeUndefined();
  });

  it("counts the event that cannot be read from one, after the ones that were read", () => {
    const first = new UnreadableLog(stream, [], "It is no event.");
    expect(first.message).toBe("The event 1 of the stream stream-1 cannot be read. It is no event.");
    expect(first.before).toEqual([]);
  });
});

describe("a pass of the work, when the log of an open stream cannot be read", () => {
  /** Three streams asked for, the first of which holds an event that cannot be read. */
  async function asked(): Promise<{ app: TestApplication; told: RecordedTroubles["told"] }> {
    const { app, told } = listening();
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await plan(app, third, oneStep);
    await spoil(app.store, stream);
    return { app, told };
  }

  it("takes every other stream to the trunk, tells of that one, and writes nothing more in its log", async () => {
    const { app, told } = await asked();

    await runUntilIdle(app);

    expect((await statusOf(app, other)).status).toBe("merged");
    expect((await statusOf(app, third)).status).toBe("merged");
    expect(rowsOf(app, stream)).toBe(2);
    expect(app.world.log.filter((line) => line.includes(stream))).toEqual([]);
    // Told at every reading, in the same words about the same thing: whoever listens says it once.
    expect(told.length).toBeGreaterThan(0);
    for (const each of told) expect(each).toEqual(TROUBLE);
    // The stream is still open in the store: nothing of it was changed, and the next pass tells again.
    expect(await app.store.transaction((tx) => tx.openStreams())).toContain(stream);
  });

  it.each([
    ["starts the streams that are ready", startReadyStreams],
    ["looks for a stream that nothing will answer", releaseStranded],
    ["takes up again what stopped for a reason that passes", revisitStopped],
  ])("tells of it when it %s", async (_, look) => {
    const { app, told } = await asked();

    await look(app);

    expect(told).toEqual([TROUBLE]);
  });

  it("does nothing for it, even where the events before the one that cannot be read wait for an answer", async () => {
    const { app } = listening();
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    // The run of the stream is asked for. Its effect is taken away, so that only the log speaks.
    await app.store.transaction(async (tx) => {
      for (const pending of await tx.pendingEffects()) await tx.completeEffect(pending.id);
    });
    await spoil(app.store, stream);

    expect(await releaseStranded(app)).toBe(0);
    expect(rowsOf(app, stream)).toBe(3);
  });

  it("is no reason to wake: boros does not take up again a stream of which it only read how it stopped", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, stream, oneStep);
    // The trunk is tried again after each pause of the policy before the stream stops for it.
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await nextWake(app)).toBeGreaterThan(clock.now());

    await spoil(app.store, stream);

    expect(await nextWake(app)).toBeUndefined();
    const rows = rowsOf(app, stream);
    clock.advance(MS_PER_DAY);
    await runUntilIdle(app);
    expect(rowsOf(app, stream)).toBe(rows);
  });

  it("carries out once the effect that such a stream still waited for, and is rid of it: the report is rejected", async () => {
    const { app } = listening();
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await startReadyStreams(app);
    await spoil(app.store, stream);

    await runUntilIdle(app);

    expect((await statusOf(app, other)).status).toBe("merged");
    expect(app.world.log.filter((line) => line.includes(stream))).toEqual(["run stream-1 step 0 attempt 1"]);
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
    expect(rowsOf(app, stream)).toBe(3);
  });

  it("does not keep boros from starting: the work of such a stream is not taken for stopping", async () => {
    const { app } = listening();
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    await spoil(app.store, stream);

    expect(await stopStrays(app)).toBe(0);
  });
});

describe("a stream whose log cannot be read, as whoever asks finds it", () => {
  it("is listed among the others as far as it was read, in the state of a log that makes no sense", async () => {
    const { app, told } = listening();
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    const [planned] = await historyOf(app, stream);
    await spoil(app.store, stream);

    const readings = await streamsOf(app, TEST_PROJECT);

    expect(readings.map((reading) => [reading.id, reading.state.status])).toEqual([
      [stream, "inconsistent"],
      [other, "ready"],
    ]);
    expect(readings[0]).toEqual({
      id: stream,
      history: [planned],
      state: { status: "inconsistent", event: undefined, previous: "ready" },
      sessions: 0,
      usage: readings[1]?.usage,
      createdAt: planned?.meta.occurredAt,
      updatedAt: planned?.meta.occurredAt,
    });
    expect(told).toEqual([TROUBLE]);
  });

  it("is found by its name the same way, and told of", async () => {
    const { app, told } = listening();
    await plan(app, stream, oneStep);
    await spoil(app.store, stream);

    const reading = await streamOf(app, TEST_PROJECT, stream);

    expect(reading?.state).toEqual({ status: "inconsistent", event: undefined, previous: "ready" });
    expect(told).toEqual([TROUBLE]);
  });

  it("is listed the same by whoever has nowhere to tell a trouble", async () => {
    const { app } = listening();
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await spoil(app.store, stream);

    const readings = await streamsOf({ store: app.store }, TEST_PROJECT);

    expect(readings.map((reading) => reading.state.status)).toEqual(["inconsistent", "ready"]);
  });

  it("takes no command: one that is told to stop is rejected, and nothing is written in its log", async () => {
    const { app } = listening();
    await plan(app, stream, oneStep);
    await spoil(app.store, stream);

    const result = await tell(app, stream, { type: "CancelStream" });

    expect(result).toEqual({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "inconsistent" },
    });
    expect(rowsOf(app, stream)).toBe(2);
  });

  it("keeps the requests that are asked beside its own from waiting: they are taken in as ever", async () => {
    const inbox = new FakeInbox();
    const app = testApplication({ inbox });
    inbox.ask(TEST_PROJECT, waitingRequest(1), waitingRequest(2));
    await takeIn(app, TEST_PROJECT);
    await spoil(app.store, StreamIdSchema.parse("asked-1"));
    inbox.ask(TEST_PROJECT, waitingRequest(3));

    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({ opened: ["asked-3"], problems: [] });
    expect((await statusOf(app, StreamIdSchema.parse("asked-3"))).status).toBe("queued");
  });
});
