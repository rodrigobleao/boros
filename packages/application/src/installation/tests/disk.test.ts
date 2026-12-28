import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { propose } from "../../improve/propose.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { measured, NOTHING } from "../../testing/proposing.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { DISK_LOOK_AGAIN_MS } from "../disk.ts";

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
  return said.filter((wrong, index) => JSON.stringify(wrong) !== JSON.stringify(said[index - 1]));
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
    await expect(disk.reads).toBe(0);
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
