import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DISK_LOOK_AGAIN_MS } from "./disk.ts";
import { workUntilTold } from "./front.ts";
import type { WorkStore } from "./ports.ts";
import { propose } from "./propose.ts";
import { nextWake, runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { FakeDisk } from "./testing/disk.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { measured, NOTHING } from "./testing/proposing.ts";
import { oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";

/** Three gigabytes and a half: under the floor of five of the test policy, and told as three. */
const SHORT_BYTES = 3_500_000_000;

/** What a disk that is short says, under the floor of the test policy. */
const SHORT_WORDS =
  "The disk of the data folder has 3 GB free, under the floor of 5 GB of the policy: no run, gate or review starts until there is room again.";

/** An application whose disk the test fills and empties, and whose troubles it reads. */
function onDisk(free: number, policy = TEST_POLICY) {
  const disk = new FakeDisk(free);
  const troubles = new RecordedTroubles();
  const clock = handClock();
  return { app: testApplication({ disk, troubles, clock, policy }), disk, troubles, clock };
}

/** The words told about the disk, each telling once in a row, as an adapter that says each once would say them. */
function saidOnce(troubles: RecordedTroubles): string[][] {
  const said = troubles.ofDisk.map(({ wrong }) => [...wrong]);
  return said.filter((wrong, at) => JSON.stringify(wrong) !== JSON.stringify(said[at - 1]));
}

describe("a disk under the floor of the policy", () => {
  it("starts no stream, and the stream starts by itself on its first attempt once there is room", async () => {
    const { app, disk, troubles } = onDisk(SHORT_BYTES);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.requests).toEqual([]);
    expect(app.world.log).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("ready");
    // The same name every time, so that whoever stands behind the port knows what a trouble is about.
    expect(new Set(troubles.ofDisk.map(({ about }) => about))).toEqual(new Set(["the disk"]));
    expect(saidOnce(troubles)).toEqual([[SHORT_WORDS]]);

    disk.free = 6_000_000_000;
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "merge stream-1",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(saidOnce(troubles)).toEqual([[SHORT_WORDS], []]);
  });

  it("runs no gates of a run that ended, and runs them once there is room, with no attempt spent", async () => {
    const { app, disk } = onDisk(6_000_000_000);
    app.world.onRun = () => {
      disk.free = SHORT_BYTES;
      return { kind: "succeeded", summary: "done" };
    };
    await plan(app, stream, oneStep);
    const seen = await runUntilIdle(app);

    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
    expect((await statusOf(app, stream)).status).toBe("verifying");
    // The gates are held back: the work looks at the disk again a minute later.
    expect(await nextWake(app, undefined, seen)).toBe(app.clock.now() + DISK_LOOK_AGAIN_MS);

    disk.free = 6_000_000_000;
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "merge stream-1",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("lets what is already under way end, and carries out what only touches the repository", async () => {
    const { app, disk } = onDisk(6_000_000_000);
    app.world.onGates = () => {
      disk.free = 0;
      return { kind: "passed" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "merge stream-1",
    ]);
    expect(app.world.notices).toHaveLength(1);
  });

  it("is looked at once each time the work looks at the store", async () => {
    const { app, disk } = onDisk(SHORT_BYTES);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(disk.reads).toBe(1);
  });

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

  it("wakes an effect that is not due yet when it is due, and not a minute ahead", async () => {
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

  it("starts no proposing run", async () => {
    const { app, project, asked } = await measured({}, []);
    const short = { ...app, disk: new FakeDisk(SHORT_BYTES) };

    expect(await propose(short, project)).toEqual(NOTHING);
    expect(asked()).toEqual([]);
    await propose(app, project);
    expect(asked()).toHaveLength(1);
  });
});

describe("a floor of zero", () => {
  it("never stops anything, however full the disk is, and the disk is not even read", async () => {
    const off = PolicySchema.parse({ ...TEST_POLICY, disk: { floorGigabytes: 0 } });
    const { app, disk, troubles } = onDisk(0, off);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app)).toBeUndefined();
    expect(disk.reads).toBe(0);
    expect(saidOnce(troubles)).toEqual([[]]);
  });
});

describe("a disk that cannot be read", () => {
  it("stops nothing, and is told with what the failure said", async () => {
    const { app, disk, troubles } = onDisk(0);
    disk.failing = "The volume went away.";
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app)).toBeUndefined();
    expect(saidOnce(troubles)).toEqual([
      ["The free space of the disk of the data folder could not be read. The volume went away."],
    ]);

    disk.failing = undefined;
    disk.free = 6_000_000_000;
    await runUntilIdle(app);
    expect(saidOnce(troubles).at(-1)).toEqual([]);
  });
});

describe("two streams and a disk that is short", () => {
  it("starts neither, and both start once there is room", async () => {
    const { app, disk } = onDisk(SHORT_BYTES);
    const other = StreamIdSchema.parse("stream-2");
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests).toEqual([]);

    disk.free = 6_000_000_000;
    await runUntilIdle(app);
    expect([(await statusOf(app, stream)).status, (await statusOf(app, other)).status]).toEqual([
      "merged",
      "merged",
    ]);
  });
});
