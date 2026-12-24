import {
  CommandIdSchema,
  isInFlight,
  PlanSchema,
  PolicySchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "./handle-command.ts";
import { runUntilIdle } from "./run.ts";
import { handClock, sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { fromOwner, historyOf, plan, statusOf, stream, twoSteps } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";

describe("a planned stream", () => {
  it("runs each step, passes the gates, commits and enters the trunk", async () => {
    const app = testApplication({});
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "run stream-1 step 1 attempt 1",
      "gates stream-1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
  });

  it("numbers its events with no gap, all in the project that asked, and names who did what", async () => {
    const app = testApplication({});
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history.map((event) => event.meta.sequence)).toEqual(history.map((_, index) => index + 1));
    expect(new Set(history.map((event) => event.meta.project))).toEqual(new Set([TEST_PROJECT.id]));
    expect(history[0]?.meta.actor).toEqual({ kind: "person", id: "ana" });
    expect(history[1]?.meta.actor).toEqual({ kind: "system" });
  });

  it("gives a failed step another attempt", async () => {
    const app = testApplication({});
    app.world.onRun = ({ attempt }) =>
      attempt === 1 ? { kind: "failed", why: "the agent gave up" } : { kind: "succeeded", summary: "done" };
    await plan(app, stream, PlanSchema.parse([twoSteps[0]]));
    await runUntilIdle(app);

    expect(app.world.log).toContain("run stream-1 step 0 attempt 2");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is parked, with the trunk untouched, when a step keeps failing its gates, once what is left was planned again", async () => {
    const app = testApplication({});
    const trunkBefore = app.world.trunk;
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 test failed" });
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    // The default policy: two attempts, a new plan of what is left, and two attempts at its first step.
    const sessions = app.world.log.filter((line) => !line.startsWith("gates"));
    expect(sessions).toEqual([
      "run stream-1 step 0 attempt 1",
      "run stream-1 step 0 attempt 2",
      "replan stream-1",
      "run stream-1 step 0 attempt 1",
      "run stream-1 step 0 attempt 2",
    ]);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The gate tests failed. It reported: 1 test failed",
      at: { status: "verifying", step: 0 },
    });
    expect(app.world.trunk).toBe(trunkBefore);
  });
});

describe("a command", () => {
  it("does nothing the second time it arrives with the same id", async () => {
    const app = testApplication({});
    expect((await plan(app, stream, twoSteps, "command-1")).kind).toBe("accepted");
    expect((await plan(app, stream, twoSteps, "command-1")).kind).toBe("duplicate");
    expect(await historyOf(app, stream)).toHaveLength(1);
  });

  it("is refused when the stream belongs to another project", async () => {
    const app = testApplication({});
    await plan(app, stream, twoSteps);
    const intruder = fromOwner("command-2", ProjectIdSchema.parse("another-project"));
    const result = await app.store.transaction((tx) =>
      handleCommand(app, tx, intruder, stream, { type: "StartWork" }),
    );

    expect(result.kind).toBe("refused");
    expect((await statusOf(app, stream)).status).toBe("ready");
  });

  it("is recorded even when the rules of the stream reject it", async () => {
    const app = testApplication({});
    const result = await app.store.transaction((tx) =>
      handleCommand(app, tx, fromOwner("command-1"), stream, { type: "StartWork" }),
    );
    expect(result).toEqual({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "absent" },
    });
    expect(await app.store.transaction((tx) => tx.hasCommand(CommandIdSchema.parse("command-1")))).toBe(true);
  });
});

describe("an adapter that fails", () => {
  it("is tried again, and the stream goes on when it works", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const seal = app.world.seal.bind(app.world);
    let failures = 0;
    app.world.seal = async (project, id, label) => {
      if (failures++ === 0) throw new Error("the disk is busy");
      return seal(project, id, label);
    };
    await plan(app, stream, twoSteps);
    await runPastPauses(app, clock);

    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("parks the stream when its third try fails too, after the pauses: the stream is told, so no trouble is", async () => {
    const troubles = new RecordedTroubles();
    const clock = handClock();
    const app = testApplication({ troubles, clock });
    let calls = 0;
    app.world.seal = async () => {
      calls += 1;
      throw new Error("the disk is full");
    };
    await plan(app, stream, twoSteps);
    await runPastPauses(app, clock);

    expect(calls).toBe(3);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "the disk is full",
    });
    expect(troubles.told).toEqual([]);
  });
});

describe("streams that the policy lets work at once", () => {
  const ids = ["stream-1", "stream-2"].map((id) => StreamIdSchema.parse(id));

  it("work at the same time: the run of one does not wait for the run of the other", async () => {
    const app = testApplication({});
    let secondStarted: () => void = () => {};
    const untilTheSecondStarts = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    // The first run ends only after the second one started. One at a time, this would never end.
    app.world.onRun = async ({ workspace }) => {
      if (workspace.stream === ids[1]) secondStarted();
      else await untilTheSecondStarts;
      return { kind: "succeeded", summary: "done" };
    };
    for (const id of ids) await plan(app, id, PlanSchema.parse([twoSteps[0]]));
    await runUntilIdle(app);

    expect(await Promise.all(ids.map(async (id) => (await statusOf(app, id)).status))).toEqual([
      "merged",
      "merged",
    ]);
  });

  it("never have two effects of the same stream under way", async () => {
    const app = testApplication({});
    const underWay = new Set<string>();
    let overlapped = false;
    const exclusive = async <Value>(stream: string, work: () => Promise<Value>): Promise<Value> => {
      overlapped = overlapped || underWay.has(stream);
      underWay.add(stream);
      await Promise.resolve();
      const value = await work();
      underWay.delete(stream);
      return value;
    };
    const { start, run, seal } = app.world;
    app.world.start = (request) => exclusive(request.workspace.stream, () => start.call(app.world, request));
    app.world.run = (request) => exclusive(request.workspace.stream, () => run.call(app.world, request));
    app.world.seal = (project, id, label) => exclusive(id, () => seal.call(app.world, project, id, label));
    for (const id of ids) await plan(app, id, twoSteps);
    await runUntilIdle(app);

    expect(overlapped).toBe(false);
    expect(await Promise.all(ids.map(async (id) => (await statusOf(app, id)).status))).toEqual([
      "merged",
      "merged",
    ]);
  });
});

describe("the application, with several streams", () => {
  it("never has more of them in flight than the policy allows", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const app = testApplication({ policy });
    const ids = ["stream-1", "stream-2", "stream-3"].map((id) => StreamIdSchema.parse(id));
    let mostInFlight = 0;
    app.world.onRun = async () => {
      const states = await Promise.all(ids.map((id) => statusOf(app, id)));
      mostInFlight = Math.max(mostInFlight, states.filter(isInFlight).length);
      return { kind: "succeeded", summary: "done" };
    };
    for (const id of ids) await plan(app, id, twoSteps);
    await runUntilIdle(app);

    expect(mostInFlight).toBe(1);
    expect(await Promise.all(ids.map(async (id) => (await statusOf(app, id)).status))).toEqual([
      "merged",
      "merged",
      "merged",
    ]);
  });
});

/**
 * Every call to the outside world in a run of `twoSteps`. For each step: its workspace made ready,
 * its run, the candidate of its gates, the gates and the commit. Then the trunk, and the notice
 * that the stream is over.
 */
const CALLS_IN_A_FULL_RUN = 12;

describe.each([
  { remembers: true, runtime: "a runtime that finds its runs again" },
  { remembers: false, runtime: "a runtime that forgets its runs" },
])("the process dying at any call to the outside world, with $runtime", ({ remembers }) => {
  it("dies at every call that the work makes: none is left out", async () => {
    const world = new FakeWorld();
    world.remembers = remembers;
    const calls = await callsIn(testApplication({ world }), async (app) => {
      await plan(app, stream, twoSteps);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_IN_A_FULL_RUN);
  });

  it.each(everyDeath(CALLS_IN_A_FULL_RUN))(
    "at call $atCall, $moment it took effect: a new process finishes the stream once",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      world.remembers = remembers;
      const dying = mortal(testApplication({ store, world, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, twoSteps);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const sealed = (await historyOf(survivor, stream)).filter((event) => event.body.type === "StepSealed");
      const runs = world.log.filter((line) => line.startsWith("run"));
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(sealed).toHaveLength(twoSteps.length);
      expect(world.log.filter((line) => line.startsWith("commit"))).toHaveLength(twoSteps.length);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
      // A run that ended is paid once when the runtime finds it again. One that forgets pays at most one more.
      expect(runs.length).toBeLessThanOrEqual(twoSteps.length + (remembers ? 0 : 1));
      // The end is told at least once, and under one id however many times it is told.
      expect(new Set(world.notices.map((notice) => notice.id)).size).toBe(1);
    },
  );
});
