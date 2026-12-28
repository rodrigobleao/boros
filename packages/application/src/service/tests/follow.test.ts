import { ActorIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CursorSchema, START_OF_LOG } from "../../log/cursor.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { openOwn } from "../../testing/own.ts";
import { oneStep } from "../../testing/requests.ts";
import { boardOf, endOfLog, eventsAfter } from "../follow.ts";
import { type Asker, askForWork, streamsOf, WorkRequestSchema } from "../front.ts";
import { labelOf } from "../label.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const ELSEWHERE = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "other" });

const person = (project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse("ana") },
});

const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const posts = StreamIdSchema.parse("posts");
const intent = "Sell books in the shop.";
const asked = (stream: string) => WorkRequestSchema.parse({ intent, stream });

describe("a cursor", () => {
  it("is a whole number that is never below the start of the log, which is zero", () => {
    expect(START_OF_LOG).toBe(0);
    expect(CursorSchema.parse(7)).toBe(7);
    expect(CursorSchema.safeParse(-1).success).toBe(false);
    expect(CursorSchema.safeParse(1.5).success).toBe(false);
  });
});

describe("following the work of a project", () => {
  it("reads its events after a cursor in the order they were recorded, and none of another project", async () => {
    const app = testApplication({});
    expect(await endOfLog(app)).toBe(START_OF_LOG);
    await askForWork(app, person(), asked("books"));
    await askForWork(app, person(BLOG), asked("posts"));
    await askForWork(app, person(ELSEWHERE), asked("far"));
    await askForWork(app, person(), asked("maps"));

    const all = await eventsAfter(app, TEST_PROJECT, START_OF_LOG, 10);
    expect(all.map(({ event }) => [event.meta.stream, event.body.type])).toEqual([
      [books, "StreamOpened"],
      [maps, "StreamOpened"],
    ]);
    const [first, last] = all.map((placed) => placed.cursor);
    expect(await eventsAfter(app, TEST_PROJECT, first ?? START_OF_LOG, 10)).toEqual(all.slice(1));
    expect(await eventsAfter(app, TEST_PROJECT, START_OF_LOG, 1)).toEqual(all.slice(0, 1));
    expect((await eventsAfter(app, BLOG, START_OF_LOG, 10)).map(({ event }) => event.meta.stream)).toEqual([
      posts,
    ]);
    // The log ends at its last event, whatever its project: nothing comes after it yet.
    expect(await endOfLog(app)).toBe(last);
    expect(await eventsAfter(app, TEST_PROJECT, await endOfLog(app), 10)).toEqual([]);
  });

  it("draws a board from the streams of the project, with the cursor to follow them from", async () => {
    const app = testApplication({});
    await askForWork(app, person(), { ...asked("books"), steps: oneStep });
    await askForWork(app, person(BLOG), asked("posts"));

    const board = await boardOf(app, TEST_PROJECT);
    expect(board.streams).toEqual(await streamsOf(app, TEST_PROJECT));
    expect(board.streams.map((reading) => reading.id)).toEqual([books]);
    expect(board.cursor).toBe(await endOfLog(app));

    await askForWork(app, person(), asked("maps"));
    const since = await eventsAfter(app, TEST_PROJECT, board.cursor, 10);
    expect(since.map(({ event }) => event.meta.stream)).toEqual([maps]);
  });

  it("misses nothing that is recorded while a board is read: its cursor is from before its streams", async () => {
    const app = testApplication({});
    await askForWork(app, person(), asked("books"));
    const { store } = app;
    let readings = 0;
    // Work is asked right after the first reading of the board, as another process might.
    const interrupted = {
      ...app,
      store: {
        close: () => store.close(),
        transaction: async <Value>(work: Parameters<typeof store.transaction<Value>>[0]) => {
          const value = await store.transaction(work);
          readings += 1;
          if (readings === 1) await askForWork(app, person(), asked("maps"));
          return value;
        },
      },
    };

    const board = await boardOf(interrupted, TEST_PROJECT);
    const later = await eventsAfter(app, TEST_PROJECT, board.cursor, 10);
    expect(later.map(({ event }) => event.meta.stream)).toEqual([maps]);
  });
});

describe("the label of a stream", () => {
  it("is the first line of what was asked, and who asked for it", async () => {
    const app = testApplication({});
    const request = { intent: "  Sell books in the shop.\nBy author and by title.", stream: books };
    await askForWork(app, person(), request);
    await askForWork(app, person(), { intent, stream: maps, steps: oneStep });

    const [opened, planned] = (await streamsOf(app, TEST_PROJECT)).map(labelOf);
    expect(opened).toEqual({ title: "Sell books in the shop.", askedBy: { kind: "person", id: "ana" } });
    expect(planned).toEqual({ title: intent, askedBy: { kind: "person", id: "ana" } });
  });

  it("says that boros itself asked, for a stream that boros opened", async () => {
    const app = testApplication({});
    await openOwn(app, books, ["Two of three steps failed at their first run."], "Run the tests once.");

    const [own] = (await streamsOf(app, TEST_PROJECT)).map(labelOf);
    expect(own).toEqual({ title: "Run the tests once.", askedBy: { kind: "system" } });
  });

  it("is the name of the stream when what was asked says nothing on its first line", async () => {
    const app = testApplication({});
    await askForWork(app, person(), { intent: " \n ", stream: books });

    const [blank] = (await streamsOf(app, TEST_PROJECT)).map(labelOf);
    expect(blank?.title).toBe("The stream books");
  });
});
