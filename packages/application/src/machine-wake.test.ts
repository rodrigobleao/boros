import { InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type Shift, workUntilTold } from "./front.ts";
import type { WorkStore } from "./ports.ts";
import { nextWake, runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { DONE } from "./testing/endings.ts";
import { testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { oneStep, plan, statusOf } from "./testing/requests.ts";
import {
  policyWatchingMachine,
  READ_OVER_LOAD_LIMIT,
  TurningMachineGauge,
} from "./testing/watched-machine.ts";

const paused = StreamIdSchema.parse("paused-before-its-gates");
const held = StreamIdSchema.parse("held-by-its-runtime");

const HOLD_MS = 5 * MS_PER_MINUTE;
const PAUSE_MS = 10 * MS_PER_MINUTE;
const PAUSES = { effectTries: { firstPauseSeconds: 600, maxPauseSeconds: 900 } };

function storeFailingOnDemand() {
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
  return { store, failures };
}

function shiftWhoseFirstPassFails(failures: { left: number }, waits: unknown[]): Shift {
  return {
    before: () => {
      failures.left = 1;
    },
    wait: (ms) => waits.push(ms) < 0,
    afterFailure: "goesOn",
  };
}

async function onePausedAndOneHeld() {
  const clock = handClock();
  const machineGauge = new TurningMachineGauge();
  const { store, failures } = storeFailingOnDemand();
  const app = testApplication({ store, clock, machineGauge, policy: policyWatchingMachine(1, 2, PAUSES) });
  const holdEnds = InstantSchema.parse(clock.now() + HOLD_MS);
  const pauseEnds = InstantSchema.parse(clock.now() + PAUSE_MS);
  let refused = false;
  app.world.onRun = ({ workspace }) => {
    if (workspace.stream === paused || refused) return DONE;
    refused = true;
    return { kind: "postponed", why: "out of quota", until: holdEnds };
  };
  let failed = false;
  app.world.onGates = () => {
    if (failed) return { kind: "passed" };
    failed = true;
    throw new Error("The runner of the gates went away.");
  };
  for (const id of [paused, held]) await plan(app, id, oneStep);
  return { app, clock, machineGauge, failures, holdEnds, pauseEnds };
}

describe("when the work wakes for a stream that the machine alone holds back", () => {
  it("is not now, though its runtime takes work again: it is when the stream that has the place goes on", async () => {
    const { app, clock, machineGauge, holdEnds, pauseEnds } = await onePausedAndOneHeld();
    expect(await nextWake(app, undefined, await runUntilIdle(app))).toBe(holdEnds);

    clock.advance(HOLD_MS);
    machineGauge.turns.overLoadLimit();
    const seen = await runUntilIdle(app);
    expect(seen).toEqual({
      disk: { kind: "room" },
      places: { open: 1, why: READ_OVER_LOAD_LIMIT },
      holding: new Set([paused]),
    });
    expect((await statusOf(app, held)).status).toBe("ready");
    expect(await nextWake(app, undefined, seen)).toBe(pauseEnds);
    expect(await nextWake(app)).toBe(clock.now());
  });

  it("is what the work waits for by itself, and every stream ends though the machine stays over its limit", async () => {
    const { app, clock, machineGauge } = await onePausedAndOneHeld();
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        machineGauge.turns.overLoadLimit();
        if (ms !== undefined) clock.advance(ms);
        return ms !== undefined && waits.length < 10;
      },
    });

    expect(waits).toEqual([HOLD_MS, PAUSE_MS - HOLD_MS, undefined]);
    expect((await statusOf(app, paused)).status).toBe("merged");
    expect((await statusOf(app, held)).status).toBe("merged");
  });

  it("is not now either after a pass that failed, which told nothing of the machine", async () => {
    const { app, clock, machineGauge, failures } = await onePausedAndOneHeld();
    await runUntilIdle(app);
    clock.advance(HOLD_MS);
    const waitAfterFailure = async (): Promise<unknown[]> => {
      const waits: unknown[] = [];
      await workUntilTold(app, shiftWhoseFirstPassFails(failures, waits));
      return waits;
    };

    expect(await waitAfterFailure()).toEqual([0]);
    machineGauge.turns.overLoadLimit();
    expect(await waitAfterFailure()).toEqual([PAUSE_MS - HOLD_MS]);
  });

  it("is now after a pass that failed when nothing holds the place that the lowest number leaves it", async () => {
    const clock = handClock();
    const machineGauge = new TurningMachineGauge();
    const { store, failures } = storeFailingOnDemand();
    const app = testApplication({ store, clock, machineGauge, policy: policyWatchingMachine(1, 2) });
    const until = InstantSchema.parse(clock.now() + HOLD_MS);
    app.world.onRun = () => ({ kind: "postponed", why: "out of quota", until });
    await plan(app, held, oneStep);
    await runUntilIdle(app);
    clock.advance(HOLD_MS);
    machineGauge.turns.overLoadLimit();

    const waits: unknown[] = [];
    await workUntilTold(app, shiftWhoseFirstPassFails(failures, waits));
    expect(waits).toEqual([0]);
  });
});
