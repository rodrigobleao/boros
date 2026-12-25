import { ActorIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type Asker, askForWork, streamOf, tellStream, WorkRequestSchema } from "./front.ts";
import { ProjectConfigSchema } from "./project.ts";
import { startReadyStreams } from "./run.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { oneStep } from "./testing/requests.ts";
import { spoil } from "./testing/unreadable.ts";

const person = (project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse("ana") },
});
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const ELSEWHERE = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "elsewhere" });

const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const intent = "Sell books in the shop.";
const requestAfter = (...after: string[]) => WorkRequestSchema.parse({ intent, stream: "maps", after });
const booksRequest = WorkRequestSchema.parse({ intent, stream: "books" });

function applicationThatKeepsCommands() {
  const store = new MemoryStore();
  const commands: string[] = [];
  const app = testApplication({
    store: {
      close: () => {},
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            recordCommand: (command) => {
              commands.push(command.stream);
              return tx.recordCommand(command);
            },
          }),
        ),
    },
  });
  return { app, store, commands };
}

const openingOf = async (app: TestApplication) =>
  (await streamOf(app, TEST_PROJECT, maps))?.history.map(({ body }) => body);

describe("a request that names the streams it comes after", () => {
  it("names one to eight streams, none of them twice", () => {
    const isTaken = (after: unknown) => WorkRequestSchema.safeParse({ intent, after }).success;
    expect(isTaken(["books"])).toBe(true);
    expect(isTaken([])).toBe(false);
    expect(isTaken(["books", "books"])).toBe(false);
    expect(isTaken(Array.from({ length: 9 }, (_, place) => `stream-${place}`))).toBe(false);
  });

  it("opens a stream whose first event names them, with its steps or with none", async () => {
    const { app } = applicationThatKeepsCommands();
    await askForWork(app, person(), booksRequest);
    expect(await askForWork(app, person(), requestAfter("books"))).toMatchObject({
      stream: maps,
      result: { kind: "accepted" },
    });
    expect(await openingOf(app)).toStrictEqual([{ type: "StreamOpened", intent, after: [books] }]);

    const planned = applicationThatKeepsCommands().app;
    await askForWork(planned, person(), booksRequest);
    await askForWork(planned, person(), { ...requestAfter("books"), steps: oneStep });
    expect(await openingOf(planned)).toStrictEqual([
      { type: "StreamPlanned", intent, plan: oneStep, after: [books] },
    ]);
  });

  it.each([
    { named: "a stream that does not exist", after: ["books", "nowhere"], refused: "nowhere" },
    { named: "its own stream", after: ["books", "maps"], refused: "maps" },
    { named: "a stream of another project", after: ["books", "posts"], refused: "posts" },
    { named: "a stream of another organization", after: ["books", "far"], refused: "far" },
  ])("is refused with the name when it names $named, and nothing is recorded", async ({ after, refused }) => {
    const { app, store, commands } = applicationThatKeepsCommands();
    await askForWork(app, person(), booksRequest);
    await askForWork(app, person(BLOG), WorkRequestSchema.parse({ intent, stream: "posts" }));
    await askForWork(app, person(ELSEWHERE), WorkRequestSchema.parse({ intent, stream: "far" }));
    const eventsBefore = store.allEvents().length;

    expect(await askForWork(app, person(), requestAfter(...after))).toStrictEqual({
      stream: maps,
      result: { kind: "after_refused", name: refused },
    });

    expect(commands).toEqual(["books", "posts", "far"]);
    expect(store.allEvents()).toHaveLength(eventsBefore);
    expect(await openingOf(app)).toBeUndefined();
  });

  it("is taken under the key it was refused with, once the stream it names is there", async () => {
    const { app } = applicationThatKeepsCommands();
    const once = { key: "order-1", digest: () => "made-from-the-key" };
    const ask = async () => (await askForWork(app, person(), requestAfter("books"), once)).result.kind;

    expect(await ask()).toBe("after_refused");
    await askForWork(app, person(), booksRequest);
    expect([await ask(), await ask()]).toEqual(["accepted", "duplicate"]);
  });

  it("may name a stream that already ended elsewhere, and is then parked by the next pass", async () => {
    const { app } = applicationThatKeepsCommands();
    await askForWork(app, person(), booksRequest);
    await tellStream(app, person(), books, { type: "CancelStream" });

    expect((await askForWork(app, person(), requestAfter("books"))).result.kind).toBe("accepted");
    expect(await startReadyStreams(app)).toBe(0);
    expect(await openingOf(app)).toMatchObject([
      { type: "StreamOpened", after: [books] },
      { type: "StreamParked", reason: "after_ended", cameAfter: books },
    ]);
  });

  it("may name a stream whose log cannot be read, since that stream exists", async () => {
    const { app, store } = applicationThatKeepsCommands();
    await askForWork(app, person(), booksRequest);
    await spoil(store, books);
    expect((await askForWork(app, person(), requestAfter("books"))).result.kind).toBe("accepted");
  });
});
