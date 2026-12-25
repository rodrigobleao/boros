import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { LoadAndFreeMemory } from "./ports.ts";
import { runUntilIdle } from "./run.ts";
import { sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "./testing/requests.ts";
import { policyWatchingMachine, TurningMachineGauge } from "./testing/watched-machine.ts";

const other = StreamIdSchema.parse("stream-2");
const BOTH = [stream, other];
const policy = policyWatchingMachine(1, 2);

const CALLS_OF_BOTH_STREAMS = 24;
const READS_OF_THE_MACHINE = 18;

class MortalMachineGauge extends TurningMachineGauge {
  private readonly dieAtRead: number;
  announceDeath: () => void = () => {};
  readonly died = new Promise<void>((resolve) => {
    this.announceDeath = resolve;
  });

  constructor(dieAtRead: number) {
    super();
    this.dieAtRead = dieAtRead;
  }

  override async readLoadAndFreeMemory(): Promise<LoadAndFreeMemory> {
    const reading = await super.readLoadAndFreeMemory();
    if (this.reads < this.dieAtRead) return reading;
    this.announceDeath();
    return new Promise<never>(() => {});
  }
}

async function workOnMachineOverItsLimit(app: TestApplication, gauge: TurningMachineGauge): Promise<void> {
  gauge.turns.overLoadLimit();
  for (const id of BOTH) await plan(app, id, twoSteps);
  await runUntilIdle(app);
}

async function expectSurvivorEndsBothStreams(store: MemoryStore, world: FakeWorld): Promise<void> {
  const machineGauge = new TurningMachineGauge();
  machineGauge.turns.overLoadLimit();
  const survivor = testApplication({ store, world, policy, machineGauge, ids: sequentialIds("second") });
  for (const id of BOTH) await plan(survivor, id, twoSteps);
  await runUntilIdle(survivor);

  for (const id of BOTH) {
    expect((await statusOf(survivor, id)).status).toBe("merged");
    const failed = (await historyOf(survivor, id)).filter(({ body }) => body.type.endsWith("Failed"));
    expect(failed).toEqual([]);
    expect(world.log.filter((line) => line === `merge ${id}`)).toHaveLength(1);
    expect(world.log.filter((line) => line.startsWith(`commit ${id} `))).toHaveLength(twoSteps.length);
  }
}

describe("the process dying while two streams work on a machine over its limit", () => {
  it("dies at every call that the work makes, and at every reading of the machine: none is left out", async () => {
    const machineGauge = new TurningMachineGauge();
    const app = testApplication({ policy, machineGauge });
    const calls = await callsIn(app, (counted) => workOnMachineOverItsLimit(counted, machineGauge));
    expect(calls).toBe(CALLS_OF_BOTH_STREAMS);
    expect(machineGauge.reads).toBe(READS_OF_THE_MACHINE);
  });

  it.each(everyDeath(CALLS_OF_BOTH_STREAMS))(
    "at call $atCall, $moment it took effect: a new process ends both streams, with no attempt charged",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const machineGauge = new TurningMachineGauge();
      const app = testApplication({ store, world, policy, machineGauge, ids: sequentialIds("first") });
      const dying = mortal(app, death);
      await Promise.race([workOnMachineOverItsLimit(dying.app, machineGauge), dying.died]);
      await dying.atRest();

      await expectSurvivorEndsBothStreams(store, world);
    },
  );

  it.each(Array.from({ length: READS_OF_THE_MACHINE }, (_, index) => index + 1))(
    "at reading %i of the machine: a new process ends both streams, with no attempt charged",
    async (dieAtRead) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const machineGauge = new MortalMachineGauge(dieAtRead);
      const app = testApplication({ store, world, policy, machineGauge, ids: sequentialIds("first") });
      await Promise.race([workOnMachineOverItsLimit(app, machineGauge), machineGauge.died]);
      expect(machineGauge.reads).toBe(dieAtRead);

      await expectSurvivorEndsBothStreams(store, world);
    },
  );
});
