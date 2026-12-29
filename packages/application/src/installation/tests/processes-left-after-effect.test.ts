import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { LeftByWork } from "../../agent/work.ts";
import type { Work } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import {
  type FakeEnding,
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import {
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
  sealStepsPastForecast,
} from "../../testing/past-forecast.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import {
  bodiesWithoutProcessesEnded,
  endedAfter,
  leaveProcessesFromEachStart,
  processesEndedIn,
} from "../../testing/processes-left.ts";
import {
  historyOf,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  tell,
  twoSteps,
  until,
} from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import type { LeftRunning } from "../../testing/work-outside.ts";

const TRIES_OF_AN_EFFECT = 3;

const other = StreamIdSchema.parse("stream-2");
const strongest = { runtime: "fake", model: "the-strongest" };
const everyRouteNamed = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: strongest,
    rescue: strongest,
    review: { runtime: "other-family", model: "reader" },
  },
});
const projectWithSetup = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});

const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };
const done: FakeEnding = { kind: "succeeded", summary: "done" };

const unreachable = () => {
  throw new Error("The agent could not be reached.");
};

function worldWithEveryKindOfRun(): FakeWorld {
  const world = new FakeWorld();
  const isPlannedAgain = () => world.requests.some(({ purpose }) => purpose === "replan");
  world.onRun = () => (isPlannedAgain() ? done : gaveUp);
  world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
  return world;
}

async function pendingTries(app: TestApplication) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.map(({ effect, retryAt }) => ({ kind: effect.kind, retryAt }));
}

async function lifeOfStreamIn(world: FakeWorld) {
  const clock = handClock();
  const app = testApplication({ world, clock });
  await plan(app, stream, oneStep);
  const tries: unknown[] = [];
  for (;;) {
    await runUntilIdle(app);
    const pending = await pendingTries(app);
    tries.push(pending);
    const [next] = pending;
    if (next?.retryAt === undefined) return { tries, history: await historyOf(app, stream) };
    clock.advance(next.retryAt - clock.now());
  }
}

describe("the processes left by the work of an effect, once it was carried out", () => {
  it("are told to the stream for every run and every round that was started, the setup of a run included", async () => {
    const world = worldWithEveryKindOfRun();
    const left = leaveProcessesFromEachStart(world);
    const app = testApplication({ world, policy: everyRouteNamed, project: projectWithSetup });
    await open(app, stream);

    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const purposes = new Set(world.requests.map(({ purpose }) => purpose));
    expect(purposes).toEqual(new Set(["plan", "implement", "diagnose", "replan", "review"]));
    expect(world.rounds.some(({ ref }) => ref.id.endsWith("-setup"))).toBe(true);
    expect(left).toHaveLength(world.requests.length + world.rounds.length);
    expect(processesEndedIn(await historyOf(app, stream))).toEqual(left);
  });

  it("are told to the stream for the analyst that reads it once it passed its forecast", async () => {
    const app = testApplication({ policy: POLICY_WITH_ANALYST });
    await mergeStreamThatGivesForecast(app);
    app.world.onAnalyze = () => ({ answer: "go_on", forecastUsd: 5, why: "Only the tests are left." });
    sealStepsPastForecast(app.world);
    const left = leaveProcessesFromEachStart(app.world);
    await plan(app, stream, twoSteps);

    await runUntilIdle(app);

    const [analysis] = requestsToAnalyst(app.world);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(left.map(({ effect }) => effect)).toContain(analysis?.run.id);
    expect(processesEndedIn(await historyOf(app, stream))).toEqual(left);
  });

  it.each([
    ["answered", () => done, "merged"],
    ["failed at every try", unreachable, "parked"],
  ])(
    "change nothing else of a stream whose run %s: its reports, its tries and its pauses are as without them",
    async (_, onRun, ending) => {
      const lives = [];
      for (const leaves of [false, true]) {
        const world = new FakeWorld();
        world.onRun = onRun;
        const left = leaves ? leaveProcessesFromEachStart(world) : [];
        const { tries, history } = await lifeOfStreamIn(world);
        expect(processesEndedIn(history)).toEqual(left);
        expect(left.length > 0).toBe(leaves);
        lives.push({ tries, bodies: bodiesWithoutProcessesEnded(history) });
        expect(lives.at(-1)?.bodies.at(-1)?.type.toLowerCase()).toBe(`stream${ending}`);
      }
      expect(lives[1]).toEqual(lives[0]);
    },
  );

  it("are told once for each try of an effect that fails, and not again at the next one", async () => {
    const world = new FakeWorld();
    world.onRun = unreachable;
    const left = leaveProcessesFromEachStart(world);

    const { history } = await lifeOfStreamIn(world);

    expect(left).toHaveLength(TRIES_OF_AN_EFFECT);
    expect(new Set(left.map(({ effect }) => effect)).size).toBe(1);
    expect(processesEndedIn(history)).toEqual(left);
  });

  it("are told to a stream that was stopped while its run was under way", async () => {
    const app = testApplication({});
    app.world.onRun = () => new Promise<FakeEnding>(() => {});
    const left = leaveProcessesFromEachStart(app.world);
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);

    await tell(app, stream, { type: "CancelStream" });
    await working;

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(left).toHaveLength(1);
    expect(processesEndedIn(await historyOf(app, stream))).toEqual(left);
  });

  it("add nothing to the history when there are none", async () => {
    const { history } = await lifeOfStreamIn(new FakeWorld());
    expect(processesEndedIn(history)).toEqual([]);
  });
});

describe("processes left by the work of an effect that could not be ended", () => {
  function applicationThatWritesTroubles() {
    const troubles = new RecordedTroubles();
    const clock = handClock();
    return { app: testApplication({ troubles, clock }), clock, troubles };
  }

  it("are said as a trouble of that work, which is over once a later try ended them", async () => {
    const { app, clock, troubles } = applicationThatWritesTroubles();
    const { world } = app;
    const left: LeftRunning[] = [];
    world.onRun = ({ run }) => {
      const [stubborn] = left;
      if (stubborn === undefined) {
        const leftByRun = world.processesLeft.leave({ kind: "run", ref: run }, 2);
        leftByRun.whyItCannotBeEnded = "They do not end.";
        left.push(leftByRun);
        return unreachable();
      }
      delete stubborn.whyItCannotBeEnded;
      return done;
    };
    await plan(app, stream, oneStep);

    await runPastPauses(app, clock);

    const id = world.requests[0]?.run.id;
    const about = `the processes left by the run ${id} of the stream stream-1`;
    const wrong = [`What run stream-1/${id} left may still be running: They do not end.`];
    const toldOfRun = troubles.ofProcessesLeft.filter((telling) => telling.about === about);
    expect(toldOfRun).toEqual([
      { about, wrong },
      { about, wrong: [] },
    ]);
    expect(troubles.kindOfEachSubject.get(about)).toBe("ended");
    expect((await statusOf(app, stream)).status).toBe("merged");
    const told = processesEndedIn(await historyOf(app, stream));
    expect(told).toEqual([{ type: "ProcessesEnded", work: "run", effect: id, count: 2 }]);
  });

  it("stop no stream when they cannot even be asked for, and are said as a trouble of each work", async () => {
    const { app, clock, troubles } = applicationThatWritesTroubles();
    const asked: Work[] = [];
    app.world.processesEndedAfterWork = async (work): Promise<LeftByWork[]> => {
      asked.push(work);
      if (work.ref.stream === stream) throw new Error("The folder cannot be read.");
      return [{ kind: "ended", work, start: "first", count: 1 }];
    };
    for (const id of [stream, other]) await plan(app, id, oneStep);

    await runPastPauses(app, clock);

    for (const id of [stream, other]) expect((await statusOf(app, id)).status).toBe("merged");
    expect(processesEndedIn(await historyOf(app, stream))).toEqual([]);
    const ofOther = asked.filter(({ ref }) => ref.stream === other);
    expect(processesEndedIn(await historyOf(app, other))).toEqual(ofOther.map((work) => endedAfter(work, 1)));
    const why =
      "What ended work left could not be looked for, and may still be running: The folder cannot be read.";
    expect(troubles.ofProcessesLeft).toHaveLength(asked.length);
    expect(troubles.ofProcessesLeft).toEqual(
      expect.arrayContaining(
        asked.map(({ kind, ref }) => ({
          about: `the processes left by the ${kind} ${ref.id} of the stream ${ref.stream}`,
          wrong: ref.stream === stream ? [why] : [],
        })),
      ),
    );
  });
});
