import {
  BYTES_PER_MEGABYTE,
  type MachineReading,
  type Policy,
  PolicySchema,
  type StreamId,
} from "@boros/kernel";
import { DONE, type FakeEnding } from "./endings.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { FakeMachineGauge } from "./machine-gauge.ts";
import { statusOf } from "./requests.ts";

const LOAD_LIMIT = 8;
const FREE_MEMORY_FLOOR_MEGABYTES = 2_000;
const LOAD_UNDER_LIMIT = 3;
const LOAD_OVER_LIMIT = 9;
const MEGABYTES_OVER_FLOOR = 4_000;
const MEGABYTES_UNDER_FLOOR = 1_999;

export const READ_UNDER_LIMITS: MachineReading = {
  kind: "under",
  load: LOAD_UNDER_LIMIT,
  freeMemoryMegabytes: MEGABYTES_OVER_FLOOR,
};
export const READ_OVER_LOAD_LIMIT: MachineReading = {
  kind: "over",
  passed: "load",
  found: LOAD_OVER_LIMIT,
  limit: LOAD_LIMIT,
};
export const READ_UNDER_MEMORY_FLOOR: MachineReading = {
  kind: "over",
  passed: "free-memory",
  found: MEGABYTES_UNDER_FLOOR,
  limit: FREE_MEMORY_FLOOR_MEGABYTES,
};
export const NOT_READ: MachineReading = { kind: "unread", why: "The system said nothing." };

export function policyWatchingMachine(lowest: number, highest: number, rest: object = {}): Policy {
  const places = { lowest, loadLimit: LOAD_LIMIT, freeMemoryFloorMegabytes: FREE_MEMORY_FLOOR_MEGABYTES };
  return PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: highest, ...rest, places });
}

export class TurningMachineGauge extends FakeMachineGauge {
  constructor() {
    super(LOAD_UNDER_LIMIT, MEGABYTES_OVER_FLOOR * BYTES_PER_MEGABYTE);
  }

  readonly turns = {
    underLimits: () => this.answerNext(LOAD_UNDER_LIMIT, MEGABYTES_OVER_FLOOR),
    overLoadLimit: () => this.answerNext(LOAD_OVER_LIMIT, MEGABYTES_OVER_FLOOR),
    underMemoryFloor: () => this.answerNext(LOAD_UNDER_LIMIT, MEGABYTES_UNDER_FLOOR),
    silent: () => {
      this.failing = "The system said nothing.";
    },
  };

  private answerNext(load: number, freeMegabytes: number): void {
    this.failing = undefined;
    this.load = load;
    this.freeMemoryBytes = freeMegabytes * BYTES_PER_MEGABYTE;
  }
}

export class WorkEndedByTest {
  readonly started: StreamId[] = [];
  private readonly endings = new Map<StreamId, () => void>();
  private lookAgain: () => void = () => {};

  readonly asked = (): Promise<void> =>
    new Promise((resolve) => {
      this.lookAgain = resolve;
    });

  startAndWaitForEnd(stream: StreamId): Promise<FakeEnding> {
    this.started.push(stream);
    return new Promise((resolve) => this.endings.set(stream, () => resolve(DONE)));
  }

  endWorkOf(stream: StreamId): void {
    const end = this.endings.get(stream);
    if (!end) throw new Error(`No work of ${stream} is under way.`);
    this.endings.delete(stream);
    end();
  }

  askForAnotherPass(): void {
    this.lookAgain();
  }
}

export function applicationWhoseRunsWait(policy = policyWatchingMachine(1, 3)) {
  const machineGauge = new TurningMachineGauge();
  const work = new WorkEndedByTest();
  const app = testApplication({ policy, machineGauge });
  app.world.onRun = ({ workspace }) => work.startAndWaitForEnd(workspace.stream);
  return { app, machineGauge, work };
}

export function statusesOf(app: TestApplication, streams: readonly StreamId[]): Promise<string[]> {
  return Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));
}
