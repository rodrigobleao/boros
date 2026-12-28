import { ActorIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application, RecordedCommand, WorkStore } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep } from "../../testing/requests.ts";
import { type Asker, askForWork, type Once, streamOf, tellStream, WorkRequestSchema } from "../front.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });

const person = (name: string, project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse(name) },
});
const ana = person("ana");

const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const intent = "Sell books in the shop.";
const wanted = WorkRequestSchema.parse({ intent });
const named = WorkRequestSchema.parse({ intent, stream: books });
const planned = WorkRequestSchema.parse({ intent, stream: books, steps: oneStep });
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

/** An application that keeps every command it recorded, to be looked at, on a clock that stands still. */
function watched() {
  const store = new MemoryStore();
  const recorded: RecordedCommand[] = [];
  const watching: WorkStore = {
    close: () => {},
    transaction: (work) =>
      store.transaction((tx) =>
        work({
          ...tx,
          recordCommand: (command) => {
            recorded.push(command);
            return tx.recordCommand(command);
          },
        }),
      ),
  };
  return { app: testApplication({ store: watching, clock: handClock(5_000) }), recorded };
}

/** A way to make an id from a text that keeps the texts it was given: the nth text gets the nth id. */
function numbering() {
  const texts: string[] = [];
  const digest = (text: string) => {
    if (!texts.includes(text)) texts.push(text);
    return `made-${texts.indexOf(text)}`;
  };
  return { texts, under: (key: string): Once => ({ key, digest }) };
}

const statusOf = async (app: Application, stream = books, project = TEST_PROJECT) =>
  (await streamOf(app, project, stream))?.state.status;

describe("asking for work", () => {
  it("opens a stream that boros names and plans, by a command of whoever asked, in their project, at that time", async () => {
    const { app, recorded } = watched();
    const asked = await askForWork(app, ana, wanted);

    expect(asked).toMatchObject({ stream: "id-1", result: { kind: "accepted" } });
    expect(recorded).toEqual([
      {
        meta: {
          id: "id-2",
          organization: TEST_PROJECT.organization,
          project: TEST_PROJECT.id,
          actor: { kind: "person", id: "ana" },
          issuedAt: 5_000,
        },
        stream: "id-1",
        type: "OpenStream",
        disposition: "accepted",
      },
    ]);
    const reading = await streamOf(app, TEST_PROJECT, asked.stream);
    expect(reading?.history.map((event) => event.body)).toEqual([{ type: "StreamOpened", intent }]);
    expect(reading?.state.status).toBe("queued");
  });

  it("keeps the name it brings, and is ready to start when it brings its steps", async () => {
    const { app, recorded } = watched();
    const asked = await askForWork(app, ana, planned);

    expect(asked).toMatchObject({ stream: books, result: { kind: "accepted" } });
    expect(recorded).toMatchObject([{ meta: { id: "id-1" }, stream: books, type: "PlanStream" }]);
    const reading = await streamOf(app, TEST_PROJECT, books);
    expect(reading?.state).toMatchObject({ status: "ready", plan: oneStep });
    expect(reading?.history.map((event) => event.body)).toMatchObject([{ type: "StreamPlanned", intent }]);
  });

  it("is rejected under a name that a stream of the project has, and refused under one of another project", async () => {
    const { app } = watched();
    await askForWork(app, ana, named);

    expect((await askForWork(app, ana, named)).result).toMatchObject({
      kind: "rejected",
      rejection: { reason: "already_planned" },
    });
    expect((await askForWork(app, person("ana", BLOG), named)).result).toEqual({ kind: "refused" });
  });

  it("is the same command to the same stream when it is asked twice under one key", async () => {
    const { app, recorded } = watched();
    const { texts, under } = numbering();
    const first = await askForWork(app, ana, wanted, under("order-1"));
    const second = await askForWork(app, ana, wanted, under("order-1"));

    expect(first).toMatchObject({ stream: "made-0", result: { kind: "accepted" } });
    expect(second).toEqual({ stream: "made-0", result: { kind: "duplicate" } });
    expect(recorded.map((command) => command.meta.id)).toEqual(["made-1"]);
    expect(texts).toEqual(['["stream","shop","ana","order-1"]', '["command","shop","ana","order-1"]']);
  });

  it("is another request under another key, from another asker, and in another project", async () => {
    const { app } = watched();
    const { under } = numbering();
    const asked = [
      await askForWork(app, ana, wanted, under("order-1")),
      await askForWork(app, ana, wanted, under("order-2")),
      await askForWork(app, person("bia"), wanted, under("order-1")),
      await askForWork(app, person("ana", BLOG), wanted, under("order-1")),
    ];

    expect(asked.map(({ result }) => result.kind)).toEqual(["accepted", "accepted", "accepted", "accepted"]);
    expect(new Set(asked.map(({ stream }) => stream)).size).toBe(asked.length);
  });

  it("makes only its command from the key when it brings a name", async () => {
    const { app } = watched();
    const { texts, under } = numbering();
    await askForWork(app, ana, named, under("order-1"));

    expect(texts).toEqual(['["command","shop","ana","order-1"]']);
    expect((await askForWork(app, ana, named, under("order-1"))).result).toEqual({ kind: "duplicate" });
  });
});

describe("telling a stream of a project what whoever answers for it says", () => {
  it("is a command of whoever said it, in their project, and the rules of the stream answer it", async () => {
    const { app, recorded } = watched();
    await askForWork(app, ana, named);

    expect(await tellStream(app, person("bia"), books, cancel)).toMatchObject({ kind: "accepted" });
    expect(recorded[1]).toMatchObject({
      meta: {
        id: expect.stringMatching(/^id-\d+$/),
        organization: TEST_PROJECT.organization,
        project: TEST_PROJECT.id,
        actor: { kind: "person", id: "bia" },
        issuedAt: 5_000,
      },
      stream: books,
      type: "CancelStream",
      disposition: "accepted",
    });
    expect((await streamOf(app, TEST_PROJECT, books))?.state).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: cancel.why,
    });
    expect(await tellStream(app, ana, books, { type: "AuthorizeStream" })).toMatchObject({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "parked" },
    });
  });

  it("does not find a stream of another project, nor one that does not exist, and records nothing", async () => {
    const { app, recorded } = watched();
    await askForWork(app, ana, named);

    expect(await tellStream(app, person("ana", BLOG), books, cancel)).toEqual({ kind: "refused" });
    expect(await tellStream(app, ana, maps, cancel)).toEqual({ kind: "refused" });
    expect(recorded).toHaveLength(1);
    expect(await statusOf(app)).toBe("queued");
  });

  it("is taken once under a key, and each word under the same key is an order of its own", async () => {
    const { app } = watched();
    const { texts, under } = numbering();
    await askForWork(app, ana, named);

    expect((await tellStream(app, ana, books, cancel, under("k"))).kind).toBe("accepted");
    expect((await tellStream(app, ana, books, cancel, under("k"))).kind).toBe("duplicate");
    expect((await tellStream(app, ana, books, { type: "ResumeStream" }, under("k"))).kind).toBe("accepted");
    expect((await tellStream(app, ana, books, { type: "AuthorizeStream" }, under("k"))).kind).toBe(
      "rejected",
    );
    expect(texts).toEqual([
      '["cancel books","shop","ana","k"]',
      '["resume books","shop","ana","k"]',
      '["authorize books","shop","ana","k"]',
    ]);
  });
});
