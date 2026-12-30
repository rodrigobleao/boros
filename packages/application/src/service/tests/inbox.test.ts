import { EventIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RecordedCommand, WorkStore } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { describeInbox } from "../../testing/inbox-contract.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf } from "../../testing/requests.ts";
import { TOO_LONG } from "../../testing/unreadable.ts";
import { takeIn } from "../inbox.ts";
import { runUntilIdle } from "../run.ts";

const books = waitingRequest(1, "Sell books", "A model for a book.");
const maps = waitingRequest(2, "Sell maps");
const pens = waitingRequest(3, "Sell pens");

/** An application whose inbox holds the given requests for the project of the tests. */
function asked(...requests: ReturnType<typeof waitingRequest>[]) {
  const inbox = new FakeInbox();
  inbox.ask(TEST_PROJECT, ...requests);
  return { inbox, app: testApplication({ inbox }) };
}

describeInbox("the inbox of the tests", () => {
  const inbox = new FakeInbox();
  let count = 0;
  return {
    inbox,
    project: TEST_PROJECT,
    elsewhere: ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" }),
    ask: (title, body) => inbox.ask(TEST_PROJECT, waitingRequest(++count, title, body)),
    written: () => inbox.written.length,
    lengthsToldTooLong: () => inbox.toldTooLong.map(({ chars }) => chars),
  };
});

describe("a request that waits in the inbox of a project", () => {
  it("becomes a stream that whoever asked opened, with its title and its text as the intent, and is told so", async () => {
    const { app, inbox } = asked(books);
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({ opened: [books.stream], problems: [] });
    const history = await historyOf(app, books.stream);
    expect(history.map((event) => event.body)).toEqual([
      { type: "StreamOpened", intent: "Sell books\n\nA model for a book." },
    ]);
    expect(history[0]?.meta).toMatchObject({
      organization: TEST_PROJECT.organization,
      project: TEST_PROJECT.id,
      actor: { kind: "person", id: "ana" },
      causedBy: books.command,
    });
    expect(inbox.written).toEqual([books.stream]);
  });

  it("is recorded as a command of its own id, of the project, at the time of the reading", async () => {
    const store = new MemoryStore();
    const recorded: RecordedCommand[] = [];
    const watched: WorkStore = {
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
    const inbox = new FakeInbox();
    inbox.ask(TEST_PROJECT, books);
    await takeIn(testApplication({ store: watched, inbox, clock: handClock(5_000) }), TEST_PROJECT);

    expect(recorded).toEqual([
      {
        meta: {
          id: books.command,
          organization: TEST_PROJECT.organization,
          project: TEST_PROJECT.id,
          actor: { kind: "person", id: "ana" },
          issuedAt: 5_000,
        },
        stream: books.stream,
        type: "OpenStream",
        disposition: "accepted",
      },
    ]);
  });

  it("is taken once: another reading opens nothing, changes nothing and has nothing to report", async () => {
    const { app, inbox } = asked(books);
    await takeIn(app, TEST_PROJECT);
    const again = await takeIn(app, TEST_PROJECT);

    expect(again).toEqual({ opened: [], problems: [] });
    expect(await historyOf(app, books.stream)).toHaveLength(1);
    expect(inbox.written).toEqual([books.stream]);
  });

  it("is taken with the others in the order they were asked", async () => {
    const { app } = asked(books, maps, pens);
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake.opened).toEqual([books.stream, maps.stream, pens.stream]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([
      books.stream,
      maps.stream,
      pens.stream,
    ]);
  });

  it("is worked like any other request, and the notice of its end names the command that opened it", async () => {
    const { app } = asked(books);
    await takeIn(app, TEST_PROJECT);
    await runUntilIdle(app);

    expect(await statusOf(app, books.stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(app.world.notices).toMatchObject([
      { stream: books.stream, ending: "merged", openedBy: books.command },
    ]);
  });
});

describe("a request whose stream holds other work", () => {
  const OF_OTHER_WORK = `The request ${maps.stream} was not taken: a stream of that name holds other work.`;

  it("is not taken, and nothing is said where it was asked, at this reading or at the next", async () => {
    const { app, inbox } = asked(books, maps, pens);
    await plan(app, maps.stream, oneStep);
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({ opened: [books.stream, pens.stream], problems: [OF_OTHER_WORK] });
    expect(inbox.acknowledgements).toEqual([books.stream, pens.stream]);
    expect((await historyOf(app, maps.stream)).map((event) => event.body.type)).toEqual(["StreamPlanned"]);

    expect(await takeIn(app, TEST_PROJECT)).toEqual({ opened: [], problems: [OF_OTHER_WORK] });
    expect(inbox.written).toEqual([books.stream, pens.stream]);
  });

  it.each([
    ["another project", { id: "blog" }],
    ["another organization", { organization: "rival" }],
  ])(
    "is not taken by %s that reads the same place: the stream is of whoever took it first",
    async (_who, other) => {
      const { app, inbox } = asked(maps);
      await takeIn(app, TEST_PROJECT);
      const second = ProjectConfigSchema.parse({ ...TEST_PROJECT, ...other });
      inbox.ask(second, maps);

      expect(await takeIn(app, second)).toEqual({ opened: [], problems: [OF_OTHER_WORK] });
      expect(inbox.acknowledgements).toEqual([maps.stream]);
      expect(await historyOf(app, maps.stream)).toHaveLength(1);
    },
  );
});

describe("a request whose name has a log of which nothing can be read", () => {
  it("is not taken when nothing can be read of a log of its name, and the others are", async () => {
    const { app, inbox } = asked(books, maps);
    await plan(app, pens.stream, oneStep);
    const [first] = await historyOf(app, pens.stream);
    if (!first) throw new Error("There is no event to spoil.");
    const meta = { ...first.meta, id: EventIdSchema.parse("spoiled"), stream: books.stream };
    await app.store.transaction((tx) => tx.append([{ meta, body: TOO_LONG }]));

    expect(await takeIn(app, TEST_PROJECT)).toEqual({
      opened: [maps.stream],
      problems: [`The request ${books.stream} was not taken: a stream of that name holds other work.`],
    });
    expect(inbox.written).toEqual([maps.stream]);
  });
});

describe("an inbox that fails", () => {
  it.each([
    ["an error", new Error("The place is away."), "The place is away."],
    ["something that is no error", "away", "away"],
  ])(
    "is a problem that the reading answers, when what waits could not be read: %s",
    async (_what, thrown, said) => {
      const { app, inbox } = asked(books);
      inbox.onWaiting = () => {
        throw thrown;
      };

      expect(await takeIn(app, TEST_PROJECT)).toEqual({
        opened: [],
        problems: [`What is asked of the project could not be read. ${said}`],
      });
      expect(await historyOf(app, books.stream)).toEqual([]);
    },
  );

  it("leaves a request taken when it could not be told so, takes the others, and tells it at the next reading", async () => {
    const { app, inbox } = asked(books, maps);
    let failures = 0;
    inbox.onAcknowledge = (request) => {
      if (request.stream === books.stream && failures++ === 0) throw new Error("The place is away.");
    };
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({
      opened: [books.stream, maps.stream],
      problems: [
        `The request ${books.stream} was taken, and that could not be said where it was asked. The place is away.`,
      ],
    });
    expect(inbox.written).toEqual([maps.stream]);

    expect(await takeIn(app, TEST_PROJECT)).toEqual({ opened: [], problems: [] });
    expect(inbox.written).toEqual([maps.stream, books.stream]);
    expect(await historyOf(app, books.stream)).toHaveLength(1);
  });
});

const all = [books, maps, pens];
const CALLS_OF_A_REQUEST = 2;
const CALLS = all.length * CALLS_OF_A_REQUEST;

describe("the process dying at any moment it tells the inbox that a request was taken", () => {
  it("dies at every call that taking them in makes, two for each request: its comments are read, and it is told", async () => {
    const inbox = new FakeInbox();
    inbox.ask(TEST_PROJECT, ...all);
    const calls = await callsIn(testApplication({ inbox }), (app) => takeIn(app, TEST_PROJECT));
    expect(calls).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process takes every request once, and tells each once",
    async (death) => {
      const store = new MemoryStore();
      const inbox = new FakeInbox();
      inbox.ask(TEST_PROJECT, ...all);
      const dying = mortal(testApplication({ store, inbox, ids: sequentialIds("first") }), death);
      await Promise.race([takeIn(dying.app, TEST_PROJECT), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, inbox, ids: sequentialIds("second") });
      const intake = await takeIn(survivor, TEST_PROJECT);

      expect(intake.problems).toEqual([]);
      expect(inbox.written).toEqual(all.map((request) => request.stream));
      for (const request of all) {
        const history = await historyOf(survivor, request.stream);
        expect(history.map((event) => event.body.type)).toEqual(["StreamOpened"]);
        expect(history[0]?.meta.causedBy).toBe(request.command);
      }
      const openedByDead = Math.floor(death.atCall / CALLS_OF_A_REQUEST);
      expect(intake.opened).toEqual(all.slice(openedByDead).map((request) => request.stream));

      await runUntilIdle(survivor);
      expect(survivor.world.notices.map((notice) => notice.openedBy)).toEqual(
        all.map((request) => request.command),
      );
    },
  );
});
