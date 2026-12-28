import {
  ActorIdSchema,
  type CommandMeta,
  NO_USAGE,
  ProjectIdSchema,
  type StreamCommand,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import type { StoredEvent, WorkStore } from "../../ports.ts";
import { type Asker, askForWork, WorkRequestSchema } from "../../service/front.ts";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import {
  applicationThatKeepsCommands,
  askStreamAfter,
  eventTypesOf,
  named,
  parksOf,
  waiting,
} from "../../testing/after.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { FORECAST_OF_TEST_POLICY } from "../../testing/projects.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";

const again = StreamIdSchema.parse("named-again");
const other = StreamIdSchema.parse("named-beside-it");
const intent = "Sell books, as asked before.";
const cancel = { type: "CancelStream", why: "The setup was broken." } as const;
const resume = { type: "ResumeStream" } as const;
const replaced = { type: "AfterReplaced", replaced: named, replacement: again };
const bia: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("bia") } };
const underOneKey = { key: "order-1", digest: (text: string) => (text.includes("stream") ? "s-1" : "c-1") };

const requestAgain = (...after: StreamId[]) =>
  WorkRequestSchema.parse({
    intent,
    stream: again,
    steps: oneStep,
    replaces: named,
    ...(after.length === 0 ? {} : { after }),
  });

const askAgain = async (app: TestApplication, ...after: StreamId[]) =>
  (await askForWork(app, bia, requestAgain(...after))).result;

const bodiesOf = async (app: TestApplication, id: StreamId): Promise<StoredEvent["body"][]> =>
  (await historyOf(app, id)).map(({ body }) => body);

const takeCommand = (app: TestApplication, id: StreamId, command: StreamCommand, meta?: CommandMeta) =>
  app.store.transaction((tx) => handleCommand(app, tx, meta ?? fromOwner(app.ids.next()), id, command));

async function askNamedAndWaiting(app: TestApplication, names: StreamId[] = [named]): Promise<void> {
  for (const name of names) await plan(app, name, oneStep);
  await askStreamAfter(app, waiting, names);
}

describe("a request that says which cancelled stream it replaces", () => {
  it.each([
    { asked: "with its steps", starts: "RunStarted" },
    { asked: "with none", starts: "PlanningStarted" },
  ] as const)(
    "has a parked stream, asked $asked, wait on the new one with nothing spent and start once that is merged",
    async ({ asked, starts }) => {
      const store = new MemoryStore();
      const app = testApplication({ store });
      await plan(app, named, oneStep);
      await askStreamAfter(app, waiting, [named], asked);
      const before = await statusOf(app, waiting);
      await tell(app, named, cancel);
      await startReadyStreams(app);
      expect(await parksOf(app, waiting)).toMatchObject([{ reason: "after_ended", cameAfter: named }]);

      expect((await askAgain(app)).kind).toBe("accepted");
      expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual(replaced);
      expect(await startReadyStreams(app)).toBe(1);

      expect((await statusOf(app, again)).status).toBe("running");
      expect(await statusOf(app, waiting)).toStrictEqual(before);
      await runUntilIdle(app);
      expect((await statusOf(app, waiting)).status).toBe("merged");
      const recorded = store.allEvents().map(({ meta, body }) => `${meta.stream} ${body.type}`);
      const entry = recorded.indexOf(`${again} StreamMerged`);
      expect(entry).toBeGreaterThan(0);
      expect(recorded.indexOf(`${waiting} ${starts}`)).toBeGreaterThan(entry);
    },
  );

  it("has a stream wait on the new one with no park at all when it comes before the pass", async () => {
    const app = testApplication({});
    await askNamedAndWaiting(app);
    await tell(app, named, cancel);

    await askAgain(app);
    expect(await startReadyStreams(app)).toBe(1);

    expect((await statusOf(app, again)).status).toBe("running");
    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned", "AfterReplaced"]);
    await runUntilIdle(app);
    expect((await statusOf(app, waiting)).status).toBe("merged");
  });

  it("may replace a stream that was told to stop and whose work has not said its last word", async () => {
    const app = testApplication({});
    await askNamedAndWaiting(app);
    await startReadyStreams(app);
    await tell(app, named, cancel);
    expect((await statusOf(app, named)).status).toBe("stopping");

    expect((await askAgain(app)).kind).toBe("accepted");
    expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual(replaced);
  });

  it("gives the command for each stream that waits, in the name of whoever asked, and says nothing in its own", async () => {
    const { app, commands } = applicationThatKeepsCommands();
    await askNamedAndWaiting(app);
    await askStreamAfter(app, other, [named]);
    await tell(app, named, cancel);
    commands.length = 0;

    await askAgain(app);

    expect(commands.map(({ stream, type, disposition }) => [stream, type, disposition])).toEqual([
      [again, "PlanStream", "accepted"],
      [waiting, "ReplaceAfter", "accepted"],
      [other, "ReplaceAfter", "accepted"],
    ]);
    expect(commands.every(({ meta }) => meta.actor === bia.actor)).toBe(true);
    const [, change] = await historyOf(app, waiting);
    expect(change?.meta.actor).toStrictEqual({ kind: "person", id: "bia" });
    expect(await bodiesOf(app, again)).toStrictEqual([
      { type: "StreamPlanned", intent, plan: oneStep, forecast: FORECAST_OF_TEST_POLICY },
    ]);
  });

  it("may come after another stream, which says so in its first event as in any other request", async () => {
    const app = testApplication({});
    await askNamedAndWaiting(app);
    await plan(app, other, oneStep);
    await tell(app, named, cancel);

    expect((await askAgain(app, other)).kind).toBe("accepted");
    expect(await bodiesOf(app, again)).toMatchObject([{ type: "StreamPlanned", after: [other] }]);
    expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual(replaced);
  });

  it("leaves the other names of a stream that waits on several as they are", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    await askNamedAndWaiting(app, [named, other]);
    await tell(app, named, cancel);
    await tell(app, other, cancel);

    await askAgain(app);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toMatchObject([{ reason: "after_ended", cameAfter: other }]);

    await tell(app, other, resume);
    await runUntilIdle(app);
    const recorded = store.allEvents().map(({ meta, body }) => `${meta.stream} ${body.type}`);
    const start = recorded.indexOf(`${waiting} RunStarted`);
    for (const name of [again, other]) {
      expect(recorded.indexOf(`${name} StreamMerged`)).toBeGreaterThan(0);
      expect(recorded.indexOf(`${name} StreamMerged`)).toBeLessThan(start);
    }
  });
});

describe("a stream that names the one replaced and does not wait on it", () => {
  async function expectLeftAlone(
    prepare: (app: TestApplication) => Promise<unknown>,
    status: string,
  ): Promise<void> {
    const { app, commands } = applicationThatKeepsCommands();
    await plan(app, named, oneStep);
    await prepare(app);
    await tell(app, named, cancel);
    expect((await statusOf(app, waiting)).status).toBe(status);
    const before = await historyOf(app, waiting);
    commands.length = 0;

    expect((await askAgain(app)).kind).toBe("accepted");

    expect(await historyOf(app, waiting)).toStrictEqual(before);
    expect(commands.map(({ stream }) => stream)).toEqual([again]);
  }

  it("is left alone when it already started, also when it waits for another run", async () => {
    await expectLeftAlone(async (app) => {
      await askStreamAfter(app, waiting, [named]);
      await takeCommand(app, waiting, { type: "StartWork" });
      const running = await statusOf(app, waiting);
      if (running.status !== "running") throw new Error(`The stream is ${running.status}.`);
      const outcome = { kind: "failed", why: "It does not build." } as const;
      const report = {
        type: "ReportRun",
        ask: running.ask,
        outcome,
        usage: { ...NO_USAGE, turns: 1 },
      } as const;
      await takeCommand(app, waiting, report);
    }, "ready");
  });

  it("is left alone when its owner cancelled it", async () => {
    await expectLeftAlone(async (app) => {
      await askStreamAfter(app, waiting, [named]);
      await tell(app, waiting, cancel);
    }, "parked");
  });

  it("is left alone when it is of another project", async () => {
    await expectLeftAlone(
      (app) =>
        takeCommand(
          app,
          waiting,
          { type: "PlanStream", intent, plan: oneStep, after: [named] },
          fromOwner("ask-in-the-blog", ProjectIdSchema.parse("blog")),
        ),
      "ready",
    );
  });
});

describe("a request that replaces a stream, sent twice under one key", () => {
  it.each([
    { meanwhile: "nothing else happened", happens: async () => {} },
    {
      meanwhile: "the one replaced was taken up again",
      happens: (app: TestApplication) => tell(app, named, resume),
    },
  ])("moves the streams that wait once, when meanwhile $meanwhile", async ({ happens }) => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    await askNamedAndWaiting(app);
    await tell(app, named, cancel);
    const ask = async () => (await askForWork(app, bia, requestAgain(), underOneKey)).result.kind;

    expect(await ask()).toBe("accepted");
    await happens(app);
    const before = [...store.allEvents()];
    expect(await ask()).toBe("duplicate");

    expect(store.allEvents()).toStrictEqual(before);
    expect(await eventTypesOf(app, waiting)).toEqual(["StreamPlanned", "AfterReplaced"]);
  });
});

describe("a request that replaces a stream, when the store fails before all of it is written", () => {
  it("leaves neither its stream nor a moved name, and is taken whole when it is sent again", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    await askNamedAndWaiting(app);
    await tell(app, named, cancel);
    const before = [...store.allEvents()];
    const failing: WorkStore = {
      close: () => {},
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            append: (events) => {
              if (events.some(({ body }) => body.type === "AfterReplaced"))
                throw new Error("The disk is full.");
              return tx.append(events);
            },
          }),
        ),
    };

    const asked = askForWork({ ...app, store: failing }, bia, requestAgain(), underOneKey);
    await expect(asked).rejects.toThrow("The disk is full.");
    expect(store.allEvents()).toStrictEqual(before);

    expect((await askForWork(app, bia, requestAgain(), underOneKey)).result.kind).toBe("accepted");
    expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual(replaced);
  });
});
