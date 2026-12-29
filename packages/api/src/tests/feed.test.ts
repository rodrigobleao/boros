import { START_OF_LOG, type StoredEvent } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { CommandIdSchema, EventIdSchema, InstantSchema, SequenceSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BoardSchema } from "../handlers.ts";
import { EventSchema } from "../routes.ts";
import {
  BLOG as blog,
  COMMENT,
  messages,
  SHOP as shop,
  type Watching,
  watching,
} from "../testing/watching.ts";

const HistorySchema = z.object({ events: z.array(EventSchema) });

let held: Watching["held"];
let served: Watching["served"];
let follow: Watching["follow"];
let ask: Watching["ask"];
let end: Watching["end"];
beforeEach(async () => {
  ({ held, served, follow, ask, end } = await watching());
});
afterEach(() => end());

describe("the feed of a project", () => {
  it("carries an event recorded after the client connected, as the events of its stream give it, and nothing from before", async () => {
    await ask("before");
    const line = await follow(`${shop}/feed`);
    expect(line.response.status).toBe(200);
    expect(line.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(line.response.headers.get("cache-control")).toBe("no-store");
    expect(line.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(line.response.headers.get("connection")).toBe("close");
    // The line says at once that it is open, before anything happens.
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);

    await ask("search");
    await held.turn();
    const message = await line.next();
    const history = await served.call("ana", "GET", `${shop}/streams/search/events`);
    const { events } = HistorySchema.parse(await history.json());
    expect(message).toEqual({ kind: "message", id: expect.stringMatching(/^[0-9]+$/), data: events[0] });
    expect(events[0]).toMatchObject({ meta: { stream: "search" }, body: { type: "StreamOpened" } });
    // Each turn waited half a second before the next: the store is asked that often when nothing is new.
    expect(held.asked).toEqual([500, 500]);
  });

  it("replays what came after a cursor, in the order it was recorded, and then goes on with what happens", async () => {
    await ask("first");
    await ask("posts", blog);
    await ask("second");
    await ask("third");

    const whole = await follow(`${shop}/feed?after=${START_OF_LOG}`);
    expect(await whole.next()).toEqual(COMMENT);
    const all = await messages(whole, 3);
    expect(all.map((message) => message.stream)).toEqual(["first", "second", "third"]);
    const ids = all.map((message) => Number(message.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(3);

    const later = await follow(`${shop}/feed?after=${all[0]?.id}`);
    expect(await later.next()).toEqual(COMMENT);
    expect(await messages(later, 2)).toEqual(all.slice(1));

    // A client that comes back says where it was in a header, and that counts, whatever its address says.
    const back = await follow(`${shop}/feed?after=${START_OF_LOG}`, { "last-event-id": all[1]?.id ?? "" });
    expect(await back.next()).toEqual(COMMENT);
    expect(await messages(back, 1)).toEqual(all.slice(2));
    await held.reached(3);
    await ask("fourth");
    held.release();
    expect((await messages(back, 1))[0]?.stream).toBe("fourth");
  });

  it("goes on from the cursor that the list of streams gave, and misses nothing that happened since", async () => {
    await ask("first");
    const listed = await served.call("ana", "GET", `${shop}/streams`);
    const board = BoardSchema.parse(await listed.json());
    expect(board.streams.map((stream) => stream.id)).toEqual(["first"]);
    await ask("second");

    const line = await follow(`${shop}/feed?after=${board.cursor}`);
    expect(await line.next()).toEqual(COMMENT);
    expect((await messages(line, 1))[0]?.stream).toBe("second");
  });

  it("carries nothing of another project", async () => {
    const line = await follow(`${blog}/feed`);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);
    await ask("search");
    await ask("posts", blog);
    await ask("maps");
    await held.turn();
    await ask("pages", blog);
    await held.turn();
    expect((await messages(line, 2)).map((message) => message.stream)).toEqual(["posts", "pages"]);
  });

  it("says that the line is alive when nothing happened for fifteen seconds of turns, and not before", async () => {
    const line = await follow(`${shop}/feed`);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);
    // Twenty-nine turns found nothing: the thirtieth finds an event, and no comment came before it.
    for (let turn = 2; turn <= 29; turn++) await held.turn();
    await ask("first");
    await held.turn();
    expect((await messages(line, 1))[0]?.stream).toBe("first");

    // The count starts again after an event: twenty-nine more quiet turns, and again no comment.
    for (let turn = 1; turn <= 29; turn++) await held.turn();
    await ask("second");
    await held.turn();
    expect((await messages(line, 1))[0]?.stream).toBe("second");

    // The thirtieth quiet turn brings a comment: it is there before the event of the turn after it.
    for (let turn = 1; turn <= 30; turn++) await held.turn();
    await ask("third");
    await held.turn();
    expect(await line.next()).toEqual(COMMENT);
    expect((await messages(line, 1))[0]?.stream).toBe("third");

    // The count starts again after a comment too: thirty-one quiet turns bring one comment, not two.
    for (let turn = 1; turn <= 31; turn++) await held.turn();
    await ask("fourth");
    await held.turn();
    expect(await line.next()).toEqual(COMMENT);
    expect((await messages(line, 1))[0]?.stream).toBe("fourth");
    expect(new Set(held.asked)).toEqual(new Set([500]));
  });

  it.each([
    [200, [0, 500]],
    [399, [0, 500]],
    [400, [0, 0, 500]],
  ])(
    "sends %i events two hundred at a turn, and reads on at once after a turn that came back full",
    async (count, waits) => {
      const stream = StreamIdSchema.parse("long");
      const recorded = Array.from({ length: count }, (_, index): StoredEvent => {
        const meta = {
          id: EventIdSchema.parse(`long-${index + 1}`),
          organization: TEST_PROJECT.organization,
          project: TEST_PROJECT.id,
          actor: { kind: "system" } as const,
          stream,
          sequence: SequenceSchema.parse(index + 1),
          causedBy: CommandIdSchema.parse("command-1"),
          occurredAt: InstantSchema.parse(index + 1),
        };
        return { meta, body: { type: "StreamResumed" } };
      });
      await served.app.store.transaction((tx) => tx.append(recorded));

      const line = await follow(`${shop}/feed?after=0`);
      expect(await line.next()).toEqual(COMMENT);
      for (let turn = 1; turn < waits.length; turn++) await held.turn();
      await held.reached(waits.length);
      expect(held.asked).toEqual(waits);
      const read = await messages(line, count);
      expect(read.map((message) => Number(message.id))).toEqual(recorded.map((_, index) => index + 1));
    },
  );
});
