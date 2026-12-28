import { MS_PER_DAY, MS_PER_MINUTE, PolicySchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  failToReachRemote,
  lasting,
  stopStreamOutsideItsWork,
  workBesideLastingRun,
} from "../testing/beside-lasting-run.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { FakeDisk } from "../testing/disk.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;
const REVISIT_TIMES = 2;
const policy = PolicySchema.parse({
  ...TEST_POLICY,
  revisit: { times: REVISIT_TIMES, afterMinutes: 10 },
});

async function eventsOfType(app: TestApplication, id: StreamId, type: string) {
  return (await historyOf(app, id)).filter(({ body }) => body.type === type).map(({ meta }) => meta);
}

const resumesOf = (app: TestApplication) => eventsOfType(app, stream, "StreamResumed");

describe("a stream that stopped outside its work, while the run of another stream goes on", () => {
  it("is still stopped one millisecond before its instant, and is taken up by boros at it", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy });
    await stopStreamOutsideItsWork(app, clock);
    app.world.onIntegrate = () => undefined;
    const { timers, lookAgain, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);
    const [stoppedAt] = (await eventsOfType(app, stream, "StreamParked")).map((meta) => meta.occurredAt);
    expect(stoppedAt).toBe(clock.now());
    expect(timers.startedForMs.at(-1)).toBe(REVISIT_WAIT_MS);

    await letTimePass(REVISIT_WAIT_MS - 1);
    await lookAgain();
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await resumesOf(app)).toEqual([]);
    expect(timers.startedForMs.at(-1)).toBe(1);

    await letTimePass(1);
    expect(await resumesOf(app)).toMatchObject([{ actor: { kind: "system" }, occurredAt: clock.now() }]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await statusOf(app, lasting)).status).toBe("running");
    await endLastingRun();
    expect((await statusOf(app, lasting)).status).toBe("merged");
  });

  it("is taken up at its instant also when it stopped while the work already waited on the other", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy });
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    const { timers, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);
    const { firstPauseSeconds } = policy.effectTries;
    expect(timers.startedForMs).toEqual([firstPauseSeconds * 1_000]);
    await letTimePass(firstPauseSeconds * 1_000);
    await letTimePass(timers.startedForMs.at(-1) ?? 0);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    await letTimePass(REVISIT_WAIT_MS - 1);
    expect(await resumesOf(app)).toEqual([]);
    app.world.onIntegrate = () => undefined;
    await letTimePass(1);
    expect(await resumesOf(app)).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await statusOf(app, lasting)).status).toBe("running");
    await endLastingRun();
  });

  it("is taken up as many times as the policy says when it keeps failing, each at its instant, and then stays stopped", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy });
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    const { timers, lookAgain, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);

    for (let wakes = 0; timers.running.size > 0 && wakes < 100; wakes++) {
      const [timer] = timers.running;
      if (timer) await letTimePass(timer.endsAt - clock.now());
    }

    const stops = (await eventsOfType(app, stream, "StreamParked")).map((meta) => meta.occurredAt);
    const resumes = await resumesOf(app);
    expect(resumes.map((meta) => meta.actor)).toEqual(Array(REVISIT_TIMES).fill({ kind: "system" }));
    expect(stops).toHaveLength(REVISIT_TIMES + 1);
    expect(resumes.map((meta) => meta.occurredAt)).toEqual(
      stops.slice(0, REVISIT_TIMES).map((stoppedAt) => stoppedAt + REVISIT_WAIT_MS),
    );

    await letTimePass(MS_PER_DAY);
    await lookAgain();
    expect(await resumesOf(app)).toHaveLength(REVISIT_TIMES);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect((await statusOf(app, lasting)).status).toBe("running");
    expect(timers.running.size).toBe(0);
    await endLastingRun();
  });

  it("is taken up when its instant comes while the work looks at the store", async () => {
    const clock = handClock();
    const disk = new FakeDisk();
    const app = testApplication({ clock, policy, disk });
    await stopStreamOutsideItsWork(app, clock);
    app.world.onIntegrate = () => undefined;
    const { timers, lookAgain, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);
    const readFreeBytes = disk.freeBytes.bind(disk);
    disk.freeBytes = () => {
      disk.freeBytes = readFreeBytes;
      clock.advance(REVISIT_WAIT_MS + 5);
      return readFreeBytes();
    };

    await lookAgain();
    expect(await resumesOf(app)).toEqual([]);
    expect(timers.startedForMs.at(-1)).toBe(0);
    await letTimePass(0);
    expect((await statusOf(app, stream)).status).toBe("merged");
    await endLastingRun();
  });

  it("is taken up at its instant and gets into the trunk under a policy whose budget is below what it spent", async () => {
    const clock = handClock();
    const costly = testApplication({ clock, policy });
    const { onRun } = costly.world;
    costly.world.usage = { ...costly.world.usage, costMicroUsd: 2_000_000 };
    costly.world.onRun = () => {
      if (costly.world.rounds.length > 0) throw new Error("The runtime did not start.");
      return { kind: "succeeded", summary: "done" };
    };
    await plan(costly, stream, twoSteps);
    await runPastPauses(costly, clock);
    expect(await statusOf(costly, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const smallBudget = PolicySchema.parse({ ...policy, budget: { streamUsd: 1 } });
    const { store, world } = costly;
    const app = testApplication({ store, world, clock, policy: smallBudget, ids: sequentialIds("later") });
    app.world.onRun = onRun;
    const { timers, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);
    expect(timers.startedForMs).toEqual([REVISIT_WAIT_MS]);

    await letTimePass(REVISIT_WAIT_MS);
    expect(await resumesOf(app)).toMatchObject([{ actor: { kind: "system" } }]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    await endLastingRun();
  });
});
