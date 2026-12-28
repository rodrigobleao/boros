import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROPOSING } from "../../agent/work.ts";
import { UnreadableLog } from "../../log/log.ts";
import type { Application, WorkStore } from "../../ports.ts";
import { workUntilTold } from "../../service/front.ts";
import { applicationThatKeepsCommands } from "../../testing/after.ts";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  ABOUT_ALL_ENDED_WORK,
  endedAfter,
  processesEndedIn,
  workNamed,
} from "../../testing/processes-left.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil } from "../../testing/unreadable.ts";
import {
  CODE,
  installWithFirstVersion,
  letEveryRunNameRule,
  RULE_FILE,
} from "../../testing/versions-of-boros.ts";

const other = StreamIdSchema.parse("stream-2");
const run = workNamed("run", stream, "run-of-dead-boros");
const round = workNamed("gates", stream, "round-of-dead-boros");

const startBoros = (app: Application, before: () => unknown = () => {}) =>
  workUntilTold(app, { before, wait: () => false });

function applicationThatWritesTroubles(store: WorkStore = new MemoryStore()) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ store, troubles });
  const toldAtEachStart = () =>
    troubles.ofProcessesLeft.filter(({ about }) => about === ABOUT_ALL_ENDED_WORK).map(({ wrong }) => wrong);
  return { app, toldAtEachStart };
}

describe("the processes left by jobs that ended while boros was down, when boros starts", () => {
  it("are ended and told after the strays were ended, whose processes count too, and before the entry point has its moment", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    const { processesLeft } = app.world;
    app.world.left = [round];
    const left = [processesLeft.leave(round, 2), processesLeft.leave(run)];
    const seen: unknown[] = [];

    await startBoros(app, async () => {
      seen.push({
        ended: processesEndedIn(await historyOf(app, stream)),
        running: left.filter(({ isRunning }) => isRunning),
        carriedOut: [...app.world.log],
      });
    });

    const ended = [endedAfter(round, 2), endedAfter(run, 1)];
    expect(seen).toEqual([{ ended, running: [], carriedOut: [] }]);
    expect(app.world.stopped).toEqual([round]);
    expect(processesEndedIn(await historyOf(app, stream))).toEqual(ended);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("are told to a stream before a new version of boros takes it up again", async () => {
    const { world, code, processUnder, stoppedUnder } = installWithFirstVersion();
    letEveryRunNameRule(world);
    const before = processUnder(stoppedUnder);
    await plan(before, stream, oneStep);
    await startBoros(before);
    const eventsBefore = (await historyOf(before, stream)).length;
    world.processesLeft.leave(run);

    const running = code.commit({ ...CODE, [RULE_FILE]: "refuse most comments\n" }, stoppedUnder);
    const after = processUnder(running);
    await startBoros(after);

    const since = (await historyOf(after, stream)).slice(eventsBefore, eventsBefore + 2);
    expect(since.map(({ body }) => body.type)).toEqual(["ProcessesEnded", "StreamResumed"]);
  });

  it("are told by boros itself, in the organization and the project of the stream", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    app.world.processesLeft.leave(run);

    await startBoros(app);

    const [opened, told] = await historyOf(app, stream);
    expect(told?.body.type).toBe("ProcessesEnded");
    const { organization, project } = opened?.meta ?? {};
    expect(told?.meta).toMatchObject({ actor: { kind: "system" }, organization, project });
  });

  it("are told once for each start of a job, however often boros starts after it", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    for (const count of [3, 1, 3]) app.world.processesLeft.leave(run, count);
    await startBoros(app);
    const history = await historyOf(app, stream);
    expect(processesEndedIn(history)).toEqual([3, 1, 3].map((count) => endedAfter(run, count)));

    for (const store of [app.store, app.store])
      await startBoros(testApplication({ store, world: app.world }));

    expect(await historyOf(app, stream)).toEqual(history);
  });

  it("are told for each when two differ only in the kind of work, the stream, the effect or the start", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    const { id } = run.ref;
    const works = [run, workNamed("gates", stream, id), workNamed("run", other, id), round];
    const once = works.map((work) => ({ kind: "ended", work, start: "first", count: 1 }) as const);
    const again = { kind: "ended", work: run, start: "second", count: 1 } as const;
    app.world.endProcessesLeftByEndedWork = async () => [...once, again];

    await startBoros(app);

    const toldTo = async (id: typeof stream) => processesEndedIn(await historyOf(app, id));
    expect(await toldTo(stream)).toEqual([run, workNamed("gates", stream, id), round, run].map(ofOne));
    expect(await toldTo(other)).toEqual([ofOne(run)]);
  });

  it("add nothing to the history of a stream whose work left none", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startBoros(app);
    await startBoros(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(processesEndedIn(await historyOf(app, stream))).toEqual([]);
  });
});

function ofOne(work: typeof run) {
  return endedAfter(work, 1);
}

describe("processes that boros could not end when it started", () => {
  it("are said as a trouble that stops neither the start nor any stream, and are ended and told at the next start, which says it no more", async () => {
    const { app, toldAtEachStart } = applicationThatWritesTroubles();
    await plan(app, stream, oneStep);
    const stubborn = app.world.processesLeft.leave(run, 2);
    app.world.processesLeft.leave(round);
    stubborn.whyItCannotBeEnded = "They do not end.";

    await startBoros(app);

    const wrong = [`What run stream-1/${run.ref.id} left may still be running: They do not end.`];
    expect(toldAtEachStart()).toEqual([wrong]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(processesEndedIn(await historyOf(app, stream))).toEqual([endedAfter(round, 1)]);

    delete stubborn.whyItCannotBeEnded;
    await startBoros(app);

    expect(stubborn.isRunning).toBe(false);
    expect(toldAtEachStart()).toEqual([wrong, []]);
    const ended = [endedAfter(round, 1), endedAfter(run, 2)];
    expect(processesEndedIn(await historyOf(app, stream))).toEqual(ended);
  });

  it("are said as a trouble when they cannot even be looked for, and boros starts and works", async () => {
    const { app, toldAtEachStart } = applicationThatWritesTroubles();
    await plan(app, stream, oneStep);
    app.world.endProcessesLeftByEndedWork = () => Promise.reject(new Error("The machine answers nothing."));

    await startBoros(app);

    expect(toldAtEachStart()).toEqual([
      [
        "What ended work left could not be looked for, and may still be running: The machine answers nothing.",
      ],
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("processes left by work that no stream of the store can be told of", () => {
  it("are ended with no error and no command, as those of a proposal and of a rehearsal", async () => {
    const { app, store, commands } = applicationThatKeepsCommands();
    const works = [workNamed("run", "shop", `${PROPOSING}1`), workNamed("gates", "rehearsal", "gates-1")];
    const left = works.map((work) => app.world.processesLeft.leave(work));

    await startBoros(app);

    expect(left.map(({ isRunning }) => isRunning)).toEqual([false, false]);
    expect(commands).toEqual([]);
    expect(store.allEvents()).toEqual([]);
  });

  it("are ended with no error when the log of their stream cannot be read, and the other streams are told", async () => {
    const { app, toldAtEachStart } = applicationThatWritesTroubles();
    for (const id of [stream, other]) await plan(app, id, oneStep);
    await spoil(app.store, stream);
    const ofOther = workNamed("run", other, "run-of-other");
    const left = [run, ofOther].map((work) => app.world.processesLeft.leave(work));

    await startBoros(app);

    expect(left.map(({ isRunning }) => isRunning)).toEqual([false, false]);
    expect(toldAtEachStart()).toEqual([[]]);
    await expect(historyOf(app, stream)).rejects.toThrow(
      "The event 2 of the stream stream-1 cannot be read.",
    );
    expect(processesEndedIn(await historyOf(app, other))).toEqual([endedAfter(ofOther, 1)]);
  });

  it("is told to a stream whose log could not be read once that log is mended", async () => {
    const store = new MemoryStore();
    const log = { isMended: false };
    const damaged: WorkStore = {
      close: () => {},
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            eventsOf: async (id) => {
              const history = await tx.eventsOf(id);
              if (log.isMended) return history;
              throw new UnreadableLog(id, history, "It is no event.");
            },
          }),
        ),
    };
    await plan(testApplication({ store }), stream, oneStep);
    const { app } = applicationThatWritesTroubles(damaged);
    app.world.processesLeft.leave(run, 2);
    await startBoros(app);
    expect(processesEndedIn(store.eventsOf(stream))).toEqual([]);

    log.isMended = true;
    await startBoros(app);

    expect(processesEndedIn(store.eventsOf(stream))).toEqual([endedAfter(run, 2)]);
  });
});
