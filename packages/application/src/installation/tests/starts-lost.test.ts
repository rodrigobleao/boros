import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROPOSING } from "../../agent/work.ts";
import { UnreadableLog } from "../../log/log.ts";
import type { Application, WorkStore } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { workUntilTold } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { applicationThatKeepsCommands } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { endedAfter, processesEndedIn, startsLostIn, workNamed } from "../../testing/processes-left.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const other = StreamIdSchema.parse("stream-2");
const run = workNamed("run", stream, "run-of-dead-boros");
const round = workNamed("gates", stream, "round-of-dead-boros");

const LAST_ALIVE_AT_MS = 1_800_000_000_000;
const killed = {
  ending: { kind: "signal", signal: "SIGKILL" },
  lastAliveAtMs: LAST_ALIVE_AT_MS,
  ranForMs: 3_422_250,
  outputEnd: "half way\n",
} as const;
const notKnown = { ending: { kind: "not_known" } } as const;

const TOLD_AS_KILLED = {
  ending: { kind: "signal", signal: "SIGKILL" },
  lastAliveAt: LAST_ALIVE_AT_MS,
  ranForMs: 3_422_250,
  outputEnd: "half way\n",
};

const lostOf = ({ kind, ref }: typeof run, facts: object) => ({
  type: "WorkStartLost",
  work: kind,
  effect: ref.id,
  ...facts,
});

const startBoros = (app: Application) => workUntilTold(app, { before: () => {}, wait: () => false });

describe("the starts of ended work that were lost, when boros starts", () => {
  it("are told to their stream by boros itself, each once with all that is known of it, however often boros starts after it", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    app.world.processesLeft.loseStart(run, killed, 2);
    app.world.processesLeft.loseStart(run, notKnown);
    app.world.processesLeft.loseStart(round, notKnown);

    await startBoros(app);

    const history = await historyOf(app, stream);
    expect(startsLostIn(history)).toEqual([
      lostOf(run, TOLD_AS_KILLED),
      lostOf(run, notKnown),
      lostOf(round, notKnown),
    ]);
    expect(processesEndedIn(history)).toEqual([endedAfter(run, 2)]);
    const told = history.find(({ body }) => body.type === "WorkStartLost");
    expect(told?.meta).toMatchObject({ actor: { kind: "system" }, project: history[0]?.meta.project });
    expect((await statusOf(app, stream)).status).toBe("merged");

    await startBoros(testApplication({ store: app.store, world: app.world }));
    expect(await historyOf(app, stream)).toEqual(history);
  });

  it("are told for each when two differ only in the kind of work, the stream, the effect or the start", async () => {
    const app = testApplication({});
    for (const id of [stream, other]) await plan(app, id, oneStep);
    const { id } = run.ref;
    const works = [run, workNamed("gates", stream, id), workNamed("run", other, id), round];
    const once = works.map((work) => ({ kind: "lost", work, start: "first", lost: notKnown }) as const);
    const again = { kind: "lost", work: run, start: "second", lost: notKnown } as const;
    app.world.endProcessesLeftByEndedWork = async () => [...once, again];

    await startBoros(app);

    const toldTo = async (id: typeof stream) => startsLostIn(await historyOf(app, id));
    expect(await toldTo(stream)).toEqual(
      [run, workNamed("gates", stream, id), round, run].map((work) => lostOf(work, notKnown)),
    );
    expect(await toldTo(other)).toEqual([lostOf(run, notKnown)]);
  });

  it("are recorded, as the processes that were ended, under an id made from a text that no version of boros may change", async () => {
    const { app, commands } = applicationThatKeepsCommands();
    await plan(app, stream, oneStep);
    app.world.endProcessesLeftByEndedWork = async () => [
      { kind: "lost", work: run, start: "books/run-1:5f0c", lost: notKnown },
      { kind: "ended", work: run, start: "books/run-1:5f0c", count: 2 },
    ];

    await startBoros(app);

    const names = `"stream":"stream-1","effect":"run-of-dead-boros","start":"books/run-1:5f0c"`;
    const idOf = (type: string) => commands.find((command) => command.type === type)?.meta.id;
    expect(idOf("RecordWorkStartLost")).toBe(app.ids.of(`{"startLostOf":"run",${names}}`));
    expect(idOf("RecordProcessesEnded")).toBe(app.ids.of(`{"processesEndedAfter":"run",${names}}`));
  });

  it("are told to no stream when their work is of none, as a daily reading or a rehearsal", async () => {
    const { app, store, commands } = applicationThatKeepsCommands();
    for (const work of [
      workNamed("run", "shop", `${PROPOSING}1`),
      workNamed("gates", "rehearsal", "gates-1"),
    ])
      app.world.processesLeft.loseStart(work, killed);

    await startBoros(app);

    expect(commands).toEqual([]);
    expect(store.allEvents()).toEqual([]);
  });

  it("are told to a stream whose log could not be read at the first start after that log is mended", async () => {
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
    const app = testApplication({ store: damaged });
    app.world.processesLeft.loseStart(run, killed);
    await startBoros(app);
    expect(startsLostIn(store.eventsOf(stream))).toEqual([]);

    log.isMended = true;
    await startBoros(app);

    expect(startsLostIn(store.eventsOf(stream))).toEqual([lostOf(run, TOLD_AS_KILLED)]);
  });
});

const setup = [{ name: "install", command: ["install-the-packages"] }];
const projectWithSetup = ProjectConfigSchema.parse({ ...TEST_PROJECT, setup });

describe("the starts that the work of an effect lost, once it was carried out", () => {
  it("are told for its run and its rounds, the setup of a run included", async () => {
    const world = new FakeWorld();
    world.onRun = ({ run: ref }) => {
      world.processesLeft.loseStart({ kind: "run", ref }, killed);
      return { kind: "succeeded", summary: "done" };
    };
    world.onGate = (_gate, _seen, { ref }) => {
      world.processesLeft.loseStart({ kind: "gates", ref }, notKnown);
      return { kind: "passed" };
    };
    const app = testApplication({ world, project: projectWithSetup });
    await plan(app, stream, oneStep);

    await runUntilIdle(app);

    const lost = startsLostIn(await historyOf(app, stream));
    const [ofSetup, ofRun, ...ofGates] = lost;
    expect(ofSetup).toMatchObject({ work: "gates", effect: expect.stringMatching(/-setup$/) });
    expect(ofRun).toEqual({
      type: "WorkStartLost",
      work: "run",
      effect: world.requests[0]?.run.id,
      ...TOLD_AS_KILLED,
    });
    expect(ofGates).not.toEqual([]);
    expect(lost).toHaveLength(1 + world.rounds.reduce((sum, { gates }) => sum + gates.length, 0));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("spend no attempt: the stream goes on as one whose run failed to answer in the same way and was not told of", async () => {
    const lives = [];
    for (const isTold of [false, true]) {
      const clock = handClock();
      const app = testApplication({ clock });
      const { world } = app;
      world.onRun = ({ run: ref }) => {
        if (world.requests.length > 1) return { kind: "succeeded", summary: "done" };
        if (isTold) world.processesLeft.loseStart({ kind: "run", ref }, killed);
        throw new Error("The run ended without a report.");
      };
      await plan(app, stream, oneStep);
      await runPastPauses(app, clock);
      const history = await historyOf(app, stream);
      expect(startsLostIn(history)).toHaveLength(isTold ? 1 : 0);
      lives.push(history.map(({ body }) => body).filter(({ type }) => type !== "WorkStartLost"));
    }
    expect(lives[1]).toEqual(lives[0]);
    expect(lives[1]?.at(-1)?.type).toBe("StreamMerged");
  });
});
