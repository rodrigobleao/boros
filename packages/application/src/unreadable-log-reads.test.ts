import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { streamOf, streamsOf } from "./front.ts";
import { takeIn } from "./inbox.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { FakeInbox, waitingRequest } from "./testing/inbox.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";
import { spoil, WHY_TOO_LONG } from "./testing/unreadable.ts";

const other = StreamIdSchema.parse("stream-2");

const TROUBLE = {
  about: "the log of the stream stream-1",
  wrong: [`The event 2 of the stream stream-1 cannot be read. ${WHY_TOO_LONG}`],
};

function listening(): { app: TestApplication; told: () => RecordedTroubles["ofLogs"] } {
  const troubles = new RecordedTroubles();
  return {
    app: testApplication({ troubles }),
    told: () => troubles.ofLogs.filter((telling) => telling.wrong.length > 0),
  };
}

function rowsOf(app: TestApplication, id: string): number {
  if (!(app.store instanceof MemoryStore))
    throw new Error("These cases count the rows of a store in memory.");
  return app.store.allEvents().filter((event) => event.meta.stream === id).length;
}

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
    expect(told()).toEqual([TROUBLE]);
  });

  it("is found by its name the same way, and told of", async () => {
    const { app, told } = listening();
    await plan(app, stream, oneStep);
    await spoil(app.store, stream);

    const reading = await streamOf(app, TEST_PROJECT, stream);

    expect(reading?.state).toEqual({ status: "inconsistent", event: undefined, previous: "ready" });
    expect(told()).toEqual([TROUBLE]);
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
