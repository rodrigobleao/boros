import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DISK_LOOK_AGAIN_MS } from "../../installation/disk.ts";
import type { Awaitable, WorkTransaction } from "../../ports.ts";
import { lasting, stopStreamOutsideItsWork, workBesideLastingRun } from "../../testing/beside-lasting-run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk, ROOMY_BYTES } from "../../testing/disk.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";
import { workUntilTold } from "../front.ts";

const policy = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 2, afterMinutes: 10 } });
const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;
const CLOCK_START_MS = 1_000;
const quick = StreamIdSchema.parse("quick");

class StoreSlowToSayTheNextWake extends MemoryStore {
  override async transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    const answer = await super.transaction(work);
    if (typeof answer === "number" && answer >= CLOCK_START_MS) await letWorkSettle();
    return answer;
  }
}

class StoreThatGoesAway extends MemoryStore {
  isGone = false;

  override transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.isGone ? Promise.reject(new Error("The store is gone.")) : super.transaction(work);
  }
}

describe("the timer of the next wake, while the run of a stream goes on", () => {
  it("is let go when something else ended the wait, so that one runs at most, and none once the work is over", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy });
    await stopStreamOutsideItsWork(app, clock);
    const { timers, lookAgain, endLastingRun } = await workBesideLastingRun(app, clock);
    const startedBefore = timers.startedForMs.length;
    await lookAgain();
    await lookAgain();
    expect(timers.startedForMs).toHaveLength(startedBefore + 2);
    expect(timers.running.size).toBe(1);

    app.world.onIntegrate = () => undefined;
    await endLastingRun();
    expect((await statusOf(app, lasting)).status).toBe("merged");
    expect(timers.running.size).toBe(0);
  });

  it("is let go when the wait ended with a failure, which ends the work", async () => {
    const clock = handClock();
    const store = new StoreThatGoesAway();
    const app = testApplication({ clock, policy, store });
    await stopStreamOutsideItsWork(app, clock);
    const { timers, endLastingRun } = await workBesideLastingRun(app, clock);
    expect(timers.running.size).toBe(1);
    store.isGone = true;
    await expect(endLastingRun()).rejects.toThrow("The store is gone.");
    expect(timers.running.size).toBe(0);
  });

  it("is set by a wake read before the effects are carried out, so work that ends at once is not missed", async () => {
    const clock = handClock(CLOCK_START_MS);
    const app = testApplication({ clock, policy, store: new StoreSlowToSayTheNextWake() });
    await stopStreamOutsideItsWork(app, clock);
    app.world.onIntegrate = () => undefined;
    await plan(app, quick, oneStep);
    const { startWakeTimer, startedForMs } = handWakeTimers(clock);
    await workUntilTold(app, { before: () => {}, wait: () => false, startWakeTimer });
    expect(new Set(startedForMs)).toEqual(new Set([REVISIT_WAIT_MS]));
    expect((await statusOf(app, quick)).status).toBe("merged");
  });

  it("is not started when no instant is waited for", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy });
    const { timers, lookAgain, endLastingRun } = await workBesideLastingRun(app, clock);
    await lookAgain();
    expect(timers.startedForMs).toEqual([]);
    await endLastingRun();
    expect(timers.startedForMs).toEqual([]);
  });

  it("ends a minute after a look that saw the disk short, and what waited for room then starts", async () => {
    const clock = handClock();
    const disk = new FakeDisk();
    const app = testApplication({ clock, policy, disk });
    const { timers, lookAgain, letTimePass, endLastingRun } = await workBesideLastingRun(app, clock);
    disk.free = 0;
    await plan(app, stream, oneStep);
    await lookAgain();
    expect((await statusOf(app, stream)).status).toBe("ready");
    expect(timers.startedForMs).toEqual([DISK_LOOK_AGAIN_MS]);

    disk.free = ROOMY_BYTES;
    await letTimePass(DISK_LOOK_AGAIN_MS);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await statusOf(app, lasting)).status).toBe("running");
    await endLastingRun();
  });
});
