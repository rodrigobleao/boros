import { type Policy, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import type { WorkStore } from "../ports.ts";
import { type Passes, runUntilIdle } from "../service/run.ts";
import { handNews } from "./beside-lasting-run.ts";
import { handClock } from "./clocks.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { TEST_POLICY } from "./projects.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "./requests.ts";
import { DONE_BY_ITSELF } from "./sessions-at-work.ts";
import { sayUrgency } from "./urgency.ts";
import { handWakeTimers } from "./wake-timers.ts";
import { FakeWorld } from "./world.ts";

export const first = StreamIdSchema.parse("first");
export const second = StreamIdSchema.parse("second");
export const third = StreamIdSchema.parse("third");
export const urgent = StreamIdSchema.parse("urgent");
export const laterUrgent = StreamIdSchema.parse("later-urgent");

export function withPlaces(places: number, more: object = {}): Policy {
  return PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: places, ...more });
}

export function countStreamsAtWork(store: WorkStore, world: FakeWorld) {
  const counted: number[] = [];
  const counting: WorkStore = {
    transaction: async (work) => {
      const answer = await store.transaction(work);
      counted.push(new Set((await world.list()).map(({ ref }) => ref.stream)).size);
      return answer;
    },
    close: () => store.close(),
  };
  return { store: counting, mostAtOnce: () => Math.max(0, ...counted) };
}

export function holdFirstSessionsOf(world: FakeWorld, ...held: readonly StreamId[]) {
  const endings = new Map<StreamId, (ending: RunEnding) => void>();
  world.onSession = ({ workspace }) => {
    const { stream } = workspace;
    if (!held.includes(stream) || endings.has(stream)) return undefined;
    const { promise, resolve } = Promise.withResolvers<RunEnding>();
    endings.set(stream, resolve);
    world.memory.write(workspace.path, `src/${stream}-half-done.ts`, "half\n");
    return promise;
  };
  return {
    hasBegun: (stream: StreamId) => endings.has(stream),
    endByItself: (stream: StreamId, ending: RunEnding = DONE_BY_ITSELF) => endings.get(stream)?.(ending),
  };
}

export function appWithPlaces(
  places: number,
  parts: Parameters<typeof testApplication>[0] = {},
  policyBeside: object = {},
) {
  const clock = handClock();
  const world = new FakeWorld();
  const { store, mostAtOnce } = countStreamsAtWork(new MemoryStore(), world);
  const app = testApplication({ clock, world, store, policy: withPlaces(places, policyBeside), ...parts });
  return { app, clock, mostAtOnce };
}

export type BenchOfPlaces = ReturnType<typeof appWithPlaces>;

export function startWork({ app, clock }: Pick<BenchOfPlaces, "app" | "clock">) {
  const news = handNews();
  const timers = handWakeTimers(clock);
  let looks = 0;
  const passes: Pick<Passes, "began" | "ended"> = {
    began: () => {},
    ended: () => {
      looks += 1;
    },
  };
  const working = runUntilIdle(app, news.asked, passes, timers.startWakeTimer);
  return {
    working,
    timers,
    countLooks: () => looks,
    lookAgain: async () => {
      news.raise();
      await letWorkSettle();
    },
    letTimePass: async (ms: number) => {
      timers.letTimePass(ms);
      await letWorkSettle();
    },
  };
}

export async function askUrgent(app: TestApplication, id: StreamId = urgent): Promise<void> {
  await plan(app, id, oneStep);
  await sayUrgency(app, id, true);
}

export function listSessions({ world }: TestApplication): string[] {
  return world.requests.map(describeSession);
}

function describeSession({ workspace, purpose, attempt, session }: RunRequest): string {
  return `${workspace.stream} ${purpose} ${attempt}${session === undefined ? "" : " goes on"}`;
}

export function streamsStopped({ world }: TestApplication): StreamId[] {
  return [...new Set(world.stopped.map(({ ref }) => ref.stream))];
}

export async function statusesOf(app: TestApplication, ...streams: readonly StreamId[]): Promise<string[]> {
  return Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));
}

export function untilMerged(app: TestApplication, ...streams: readonly StreamId[]): Promise<void> {
  return until(async () => (await statusesOf(app, ...streams)).every((status) => status === "merged"));
}
