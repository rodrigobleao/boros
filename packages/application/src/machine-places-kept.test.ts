import { EffectIdSchema, InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "./front.ts";
import { explainPlacesOpenNow } from "./places-now.ts";
import type { Application } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle, startReadyStreams } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock } from "./testing/clocks.ts";
import { FakeDisk } from "./testing/disk.ts";
import { APPROVED, DONE } from "./testing/endings.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { letWorkSettle, oneStep, plan, statusOf } from "./testing/requests.ts";
import {
  applicationWhoseRunsWait,
  policyWatchingMachine,
  statusesOf,
  TurningMachineGauge,
  WorkEndedByTest,
} from "./testing/watched-machine.ts";

const [first, second, third, fourth] = [
  StreamIdSchema.parse("stream-1"),
  StreamIdSchema.parse("stream-2"),
  StreamIdSchema.parse("stream-3"),
  StreamIdSchema.parse("stream-4"),
];

describe("a stream whose review started again once its hold was over", () => {
  it("holds a place like any other at work, so none of them loses its own when the machine turns over", async () => {
    const clock = handClock();
    const machineGauge = new TurningMachineGauge();
    const work = new WorkEndedByTest();
    const policy = policyWatchingMachine(1, 2, { review: { fromTier: "T0" } });
    const app = testApplication({ policy, clock, machineGauge });
    const holdEnds = InstantSchema.parse(clock.now() + MS_PER_MINUTE);
    app.world.onRun = ({ workspace }) =>
      workspace.stream === first ? DONE : work.startAndWaitForEnd(workspace.stream);
    app.world.onReview = () =>
      clock.now() < holdEnds ? { kind: "postponed", why: "out of quota", until: holdEnds } : APPROVED;
    const runtime: Application["runtime"] = {
      resume: app.world.resume,
      start: async (request) => {
        const again = request.purpose === "review" && request.workspace.stream === first;
        if (again && clock.now() >= holdEnds) await work.startAndWaitForEnd(first);
        return app.world.start(request);
      },
    };
    for (const id of [first, second]) await plan(app, id, oneStep);
    const working = runUntilIdle({ ...app, runtime }, work.asked);
    await letWorkSettle();
    clock.advance(MS_PER_MINUTE);
    work.askForAnotherPass();
    await letWorkSettle();
    expect(work.started).toEqual([second, first]);

    machineGauge.turns.overLoadLimit();
    work.askForAnotherPass();
    await letWorkSettle();
    work.endWorkOf(second);
    await letWorkSettle();
    expect(app.world.log).toContain(`gates ${second}`);

    work.endWorkOf(first);
    await working;
    expect(await statusesOf(app, [first, second])).toEqual(["merged", "merged"]);
  });
});

const projectWithChecks = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

async function workWithOldestBackFromChecks(turn: "underLimits" | "overLoadLimit") {
  const policy = policyWatchingMachine(1, 2, { review: { fromTier: "T0" } });
  const machineGauge = new TurningMachineGauge();
  const work = new WorkEndedByTest();
  const checks = new FakeChecks();
  checks.holdNext(1);
  const app = testApplication({ project: projectWithChecks, policy, machineGauge, checks });
  app.world.onRun = ({ workspace }) =>
    workspace.stream === first ? DONE : work.startAndWaitForEnd(workspace.stream);
  for (const id of [first, second, third]) await plan(app, id, oneStep);
  const working = runUntilIdle(app, work.asked);
  await letWorkSettle();
  expect(work.started).toEqual([second, third]);

  machineGauge.turns[turn]();
  checks.letGo();
  await letWorkSettle();
  expect(await statusesOf(app, [first, second, third])).toEqual(["assessing", "running", "running"]);
  work.endWorkOf(second);
  await letWorkSettle();
  return { app, work, working };
}

describe("a stream back from its checks while every place is held", () => {
  it("takes no place from a younger stream that goes from its run to its gates while the machine is over a limit", async () => {
    const { app, work, working } = await workWithOldestBackFromChecks("overLoadLimit");

    expect(app.world.log).toContain(`gates ${second}`);
    expect(app.world.log).not.toContain(`review ${first} round 1`);
    expect((await statusOf(app, first)).status).toBe("assessing");

    work.endWorkOf(third);
    await working;
    expect(await statusesOf(app, [first, second, third])).toEqual(["merged", "merged", "merged"]);
  });

  it("takes the first place to be left while the machine is under its limits", async () => {
    const { app, work, working } = await workWithOldestBackFromChecks("underLimits");

    const reviewed = app.world.log.indexOf(`review ${first} round 1`);
    expect(reviewed).toBeGreaterThan(-1);
    expect(app.world.log.indexOf(`gates ${second}`)).toBeGreaterThan(reviewed);

    work.endWorkOf(third);
    await working;
  });
});

const NO_ROOM_BYTES = 0;
const ROOM_BYTES = 6_000_000_000;

describe("a stream whose gates have to wait while the others work", () => {
  it.each([
    ["failed to run and wait for their next try", 1],
    ["wait for room on the disk", 0],
  ])(
    "keeps its place when the machine turns over a limit, though its gates %s",
    async (_why, roundsBegun) => {
      const clock = handClock();
      const pauses = { effectTries: { firstPauseSeconds: 60, maxPauseSeconds: 60 } };
      const machineGauge = new TurningMachineGauge();
      const disk = new FakeDisk(ROOM_BYTES);
      const work = new WorkEndedByTest();
      const app = testApplication({ policy: policyWatchingMachine(1, 3, pauses), clock, machineGauge, disk });
      app.world.onRun = ({ workspace }) => {
        if (workspace.stream !== first) return work.startAndWaitForEnd(workspace.stream);
        if (roundsBegun === 0) disk.free = NO_ROOM_BYTES;
        return DONE;
      };
      let failuresLeft = roundsBegun;
      app.world.onGates = () => {
        if (failuresLeft === 0) return { kind: "passed" };
        failuresLeft -= 1;
        throw new Error("The runner of the gates went away.");
      };
      const roundsOfFirst = () => app.world.log.filter((line) => line === `gates ${first}`).length;
      for (const id of [first, second, third]) await plan(app, id, oneStep);
      const working = runUntilIdle(app, work.asked);
      await letWorkSettle();
      expect(work.started).toEqual([second, third]);
      expect(roundsOfFirst()).toBe(roundsBegun);

      machineGauge.turns.overLoadLimit();
      disk.free = ROOM_BYTES;
      clock.advance(MS_PER_MINUTE);
      work.askForAnotherPass();
      await letWorkSettle();
      expect(roundsOfFirst()).toBe(roundsBegun + 1);
      expect(await statusesOf(app, [second, third])).toEqual(["running", "running"]);

      for (const id of [second, third]) work.endWorkOf(id);
      await working;
      expect(await statusesOf(app, [first, second, third])).toEqual(["merged", "merged", "merged"]);
    },
  );
});

describe("the streams that held a place when the work had nothing left to do now", () => {
  const ALL = [first, second, third];
  const GATES_OF_ALL = ALL.map((id) => `gates ${id}`);

  it("keep it on a machine over a limit once there is room on the disk that their gates waited for", async () => {
    const machineGauge = new TurningMachineGauge();
    const disk = new FakeDisk(ROOM_BYTES);
    const app = testApplication({
      policy: policyWatchingMachine(1, 3),
      clock: handClock(),
      machineGauge,
      disk,
    });
    app.world.onRun = () => {
      disk.free = NO_ROOM_BYTES;
      return DONE;
    };
    for (const id of ALL) await plan(app, id, oneStep);
    const logBeforeRound: number[] = [];

    await workUntilTold(app, {
      before: () => {},
      wait: () => {
        logBeforeRound.push(app.world.log.length);
        machineGauge.turns.overLoadLimit();
        disk.free = ROOM_BYTES;
        return logBeforeRound.length === 1;
      },
    });

    const [begun = 0] = logBeforeRound;
    expect(app.world.log.slice(begun, begun + ALL.length)).toEqual(GATES_OF_ALL);
    expect(await statusesOf(app, ALL)).toEqual(["merged", "merged", "merged"]);
  });

  it("keep it under a boros that starts on a machine over a limit, when their gates wait for their next try", async () => {
    const clock = handClock();
    const pauses = { effectTries: { firstPauseSeconds: 60, maxPauseSeconds: 60 } };
    const machineGauge = new TurningMachineGauge();
    const app = testApplication({ policy: policyWatchingMachine(1, 3, pauses), clock, machineGauge });
    app.world.onGates = () => {
      throw new Error("The runner of the gates went away.");
    };
    for (const id of ALL) await plan(app, id, oneStep);
    await runUntilIdle(app);
    machineGauge.turns.overLoadLimit();
    expect((await explainPlacesOpenNow(app)).open).toBe(3);

    app.world.onGates = () => ({ kind: "passed" });
    clock.advance(MS_PER_MINUTE);
    const begun = app.world.log.length;
    await runUntilIdle(app);
    expect(app.world.log.slice(begun, begun + ALL.length)).toEqual(GATES_OF_ALL);
  });
});

describe("a boros that starts on a machine over a limit", () => {
  async function twoStreamsAskedToRun() {
    const started = applicationWhoseRunsWait();
    for (const id of [first, second]) await plan(started.app, id, oneStep);
    await startReadyStreams(started.app);
    started.machineGauge.turns.overLoadLimit();
    return started;
  }

  it("counts the work that the boros before it left going, and takes all of it up", async () => {
    const { app, work } = await twoStreamsAskedToRun();
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    app.world.left = pending.map(({ stream, id }) => ({ kind: "run", ref: { stream, id } }));
    const working = runUntilIdle(app, work.asked);
    await letWorkSettle();
    expect(work.started).toEqual([first, second]);

    for (const id of [first, second]) work.endWorkOf(id);
    await working;
  });

  it("gives the lowest number of places when no work was left going", async () => {
    const { app, work } = await twoStreamsAskedToRun();
    const elsewhere = { stream: fourth, id: EffectIdSchema.parse("of-no-open-stream") };
    app.world.left = [{ kind: "run", ref: elsewhere }];
    const working = runUntilIdle(app, work.asked);
    await letWorkSettle();
    expect(work.started).toEqual([first]);

    work.endWorkOf(first);
    await letWorkSettle();
    work.endWorkOf(second);
    await working;
  });
});
