import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application, GateRequest } from "./ports.ts";
import { runUntilIdle } from "./run.ts";
import { FakeDisk } from "./testing/disk.ts";
import { DONE } from "./testing/endings.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { letWorkSettle, oneStep, plan } from "./testing/requests.ts";
import {
  applicationWhoseRunsWait,
  NOT_READ,
  policyWatchingMachine,
  READ_OVER_LOAD_LIMIT,
  READ_UNDER_LIMITS,
  READ_UNDER_MEMORY_FLOOR,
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

const NO_ROOM_BYTES = 0;
const ROOM_BYTES = 6_000_000_000;

describe("a machine over a limit of the policy", () => {
  it.each([
    ["the load is over its limit", "overLoadLimit", READ_OVER_LOAD_LIMIT],
    ["the free memory is under its floor", "underMemoryFloor", READ_UNDER_MEMORY_FLOOR],
    ["the machine cannot be read", "silent", NOT_READ],
  ] as const)(
    "gives the lowest number of places while %s, and opens them up to the highest once it is under",
    async (_when, turn, why) => {
      const { app, machineGauge, work } = applicationWhoseRunsWait(policyWatchingMachine(2, 3));
      machineGauge.turns[turn]();
      expect((await runUntilIdle(app)).places).toEqual({ open: 2, why });

      for (const id of [first, second, third, fourth]) await plan(app, id, oneStep);
      const working = runUntilIdle(app, work.asked);
      await letWorkSettle();
      expect(work.started).toEqual([first, second]);
      work.askForAnotherPass();
      await letWorkSettle();
      expect(work.started).toEqual([first, second]);

      machineGauge.turns.underLimits();
      work.askForAnotherPass();
      await letWorkSettle();
      expect(work.started).toEqual([first, second, third]);

      for (const id of [first, second, third]) work.endWorkOf(id);
      await letWorkSettle();
      work.endWorkOf(fourth);
      expect((await working).places).toEqual({ open: 3, why: READ_UNDER_LIMITS });
      expect(await statusesOf(app, [first, second, third, fourth])).toEqual(Array(4).fill("merged"));
    },
  );

  it("begins no round of gates of a stream that holds no place while the lowest number is held", async () => {
    const machineGauge = new TurningMachineGauge();
    const disk = new FakeDisk(ROOM_BYTES);
    const app = testApplication({ policy: policyWatchingMachine(1, 2), machineGauge, disk });
    app.world.onRun = () => {
      disk.free = NO_ROOM_BYTES;
      return DONE;
    };
    for (const id of [first, second]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    expect(await statusesOf(app, [first, second])).toEqual(["verifying", "verifying"]);

    disk.free = ROOM_BYTES;
    machineGauge.turns.overLoadLimit();
    const work = new WorkEndedByTest();
    let roundsWait = true;
    const gates: Application["gates"] = {
      run: async (request: GateRequest) => {
        if (roundsWait) await work.startAndWaitForEnd(request.workspace.stream);
        return app.world.run(request);
      },
    };
    const working = runUntilIdle({ ...app, gates }, work.asked);
    await letWorkSettle();
    expect(work.started).toEqual([first]);

    machineGauge.turns.underLimits();
    work.askForAnotherPass();
    await letWorkSettle();
    expect(work.started).toEqual([first, second]);

    roundsWait = false;
    for (const id of [first, second]) work.endWorkOf(id);
    await working;
    expect(await statusesOf(app, [first, second])).toEqual(["merged", "merged"]);
  });

  it.each([
    ["turns over", "overLoadLimit"],
    ["fails", "silent"],
  ] as const)(
    "lets every stream at work go on to its end when the reading %s, and starts no other",
    async (_how, turn) => {
      const { app, machineGauge, work } = applicationWhoseRunsWait();
      for (const id of [first, second, third, fourth]) await plan(app, id, oneStep);
      const working = runUntilIdle(app, work.asked);
      await letWorkSettle();
      expect(work.started).toEqual([first, second, third]);

      machineGauge.turns[turn]();
      work.askForAnotherPass();
      await letWorkSettle();
      expect(app.world.stopped).toEqual([]);

      work.endWorkOf(third);
      await letWorkSettle();
      expect(await statusesOf(app, [first, second, third, fourth])).toEqual([
        "running",
        "running",
        "merged",
        "ready",
      ]);
      work.endWorkOf(second);
      await letWorkSettle();
      expect(await statusesOf(app, [first, second, fourth])).toEqual(["running", "merged", "ready"]);

      work.endWorkOf(first);
      await letWorkSettle();
      expect(work.started).toEqual([first, second, third, fourth]);
      work.endWorkOf(fourth);
      await working;
      expect(app.world.stopped).toEqual([]);
    },
  );
});

describe("how often the machine is read", () => {
  it("is once each time the work looks at the store, as the disk is", async () => {
    const { app, machineGauge, work } = applicationWhoseRunsWait();
    const disk = new FakeDisk();
    const watched = { ...app, disk };
    await runUntilIdle(watched);
    expect(machineGauge.reads).toBe(1);

    await plan(app, first, oneStep);
    const working = runUntilIdle(watched, work.asked);
    await letWorkSettle();
    work.endWorkOf(first);
    await working;
    expect(machineGauge.reads).toBeGreaterThan(2);
    expect(machineGauge.reads).toBe(disk.reads);
  });

  it("is never with both limits off: the highest number is open, and nobody asks what is under way", async () => {
    const off = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2, places: { lowest: 1 } });
    const { app, machineGauge, work } = applicationWhoseRunsWait(off);
    machineGauge.turns.silent();
    let lists = 0;
    const underWay: Application["underWay"] = {
      stop: (left) => app.world.stop(left),
      list: () => {
        lists += 1;
        return app.world.list();
      },
    };
    for (const id of [first, second]) await plan(app, id, oneStep);
    const working = runUntilIdle({ ...app, underWay }, work.asked);
    await letWorkSettle();
    expect(work.started).toEqual([first, second]);

    for (const id of [first, second]) work.endWorkOf(id);
    expect((await working).places).toEqual({ open: 2, why: { kind: "unwatched" } });
    expect(machineGauge.reads).toBe(0);
    expect(lists).toBe(0);
  });
});
