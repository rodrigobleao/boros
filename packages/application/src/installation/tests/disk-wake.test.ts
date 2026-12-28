import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { workUntilTold } from "../../service/front.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { DISK_LOOK_AGAIN_MS } from "../disk.ts";

/** Three gigabytes and a half: under the floor of five of the test policy. */
const SHORT_BYTES = 3_500_000_000;

/** An application whose disk the test fills and empties, on a clock that only the test moves. */
function onDisk(free: number, policy = TEST_POLICY) {
  const disk = new FakeDisk(free);
  const clock = handClock();
  return { app: testApplication({ disk, clock, policy }), disk, clock };
}

describe("when the work wakes for a disk under the floor of the policy", () => {
  it("wakes the work a minute ahead, also when a runtime that was on hold takes work again", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const { app, disk, clock } = onDisk(6_000_000_000, policy);
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    let refusals = 0;
    app.world.onRun = () =>
      refusals++ === 0
        ? { kind: "postponed", why: "out of quota", until: resetsAt }
        : { kind: "succeeded", summary: "done" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(30 * MS_PER_MINUTE);
    expect(await nextWake(app)).toBe(clock.now());

    disk.free = SHORT_BYTES;
    const short = await runUntilIdle(app);
    expect(short).toEqual({ kind: "short", freeBytes: SHORT_BYTES });
    expect(DISK_LOOK_AGAIN_MS).toBe(MS_PER_MINUTE);
    expect(await nextWake(app, undefined, short)).toBe(clock.now() + DISK_LOOK_AGAIN_MS);

    disk.free = 6_000_000_000;
    const room = await runUntilIdle(app);
    expect(room).toEqual({ kind: "room" });
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app, undefined, room)).toBeUndefined();
  });

  it("wakes the work for what a pass held back, also when room comes back before the wake is asked", async () => {
    const { app, disk, clock } = onDisk(SHORT_BYTES);
    await plan(app, stream, oneStep);
    const seen = await runUntilIdle(app);
    // Room comes back between the pass and the question of when to wake: the pass held the stream back all the same.
    disk.free = 6_000_000_000;

    expect((await statusOf(app, stream)).status).toBe("ready");
    expect(await nextWake(app, undefined, seen)).toBe(clock.now() + DISK_LOOK_AGAIN_MS);
  });

  it("goes on by itself when there is room again, with nothing asked from outside", async () => {
    const { app, disk, clock } = onDisk(SHORT_BYTES);
    // The disk is freed while the first pass looks at the store, before the work asks when to wake.
    const read = disk.freeBytes.bind(disk);
    disk.freeBytes = async () => {
      const free = await read();
      disk.free = 6_000_000_000;
      return free;
    };
    await plan(app, stream, oneStep);
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        if (ms !== undefined) clock.advance(ms);
        return ms !== undefined;
      },
    });

    expect(waits).toEqual([DISK_LOOK_AGAIN_MS, undefined]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("keeps nobody awake when nothing waits for it, so the work ends as it would with room", async () => {
    const { app, clock } = onDisk(0);
    const seen = await runUntilIdle(app);
    expect(seen).toEqual({ kind: "short", freeBytes: 0 });
    expect(await nextWake(app, undefined, seen)).toBeUndefined();

    const waits: unknown[] = [];
    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        if (ms !== undefined) clock.advance(ms);
        return ms !== undefined;
      },
    });
    expect(waits).toEqual([undefined]);
  });

  it("keeps nobody awake for a move of the trunk, which waits for no room and is made while the disk is short", async () => {
    const nothingEntersByItself = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
    const { app, disk } = onDisk(6_000_000_000, nothingEntersByItself);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    disk.free = SHORT_BYTES;
    await tell(app, stream, { type: "AuthorizeStream" });
    expect((await statusOf(app, stream)).status).toBe("integrating");
    expect(await nextWake(app, undefined, { kind: "short", freeBytes: SHORT_BYTES })).toBeUndefined();

    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("wakes an effect that is not due yet when it is due, and a minute ahead once it is due and held back", async () => {
    const pause = { effectTries: { firstPauseSeconds: 600, maxPauseSeconds: 900 } };
    const { app, disk, clock } = onDisk(6_000_000_000, PolicySchema.parse({ ...TEST_POLICY, ...pause }));
    app.world.onGates = () => {
      disk.free = SHORT_BYTES;
      throw new Error("The runner of the gates went away.");
    };
    await plan(app, stream, oneStep);
    const seen = await runUntilIdle(app);

    expect(seen.kind).toBe("short");
    expect(await nextWake(app, undefined, seen)).toBe(clock.now() + 600 * 1_000);

    // Its pause is over while the disk is still short: it is due, held back, and woken a minute ahead.
    clock.advance(600 * 1_000);
    const later = await runUntilIdle(app);
    expect(later.kind).toBe("short");
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1", "gates stream-1"]);
    expect(await nextWake(app, undefined, later)).toBe(clock.now() + DISK_LOOK_AGAIN_MS);
  });

  it("looks at the disk again a minute later after a pass that failed, which told nothing of it", async () => {
    const memory = new MemoryStore();
    const failures = { left: 0 };
    const store: WorkStore = {
      close: async () => {},
      transaction: (work) => {
        if (failures.left === 0) return memory.transaction(work);
        failures.left -= 1;
        return Promise.reject(new Error("The store is gone."));
      },
    };
    const app = testApplication({ store, disk: new FakeDisk(SHORT_BYTES), clock: handClock() });
    await plan(app, stream, oneStep);
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: () => {
        failures.left = 1;
      },
      wait: (ms) => waits.push(ms) < 0,
      afterFailure: "goesOn",
    });

    expect(waits).toEqual([DISK_LOOK_AGAIN_MS]);
  });
});
