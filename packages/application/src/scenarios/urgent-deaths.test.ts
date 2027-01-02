import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { runUntilIdle } from "../service/run.ts";
import { handNews } from "../testing/beside-lasting-run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { entriesInOrder } from "../testing/entry-line.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf, until } from "../testing/requests.ts";
import { typesOf } from "../testing/sessions-at-work.ts";
import {
  askUrgent,
  countStreamsAtWork,
  holdFirstSessionsOf,
  second,
  statusesOf,
  urgent,
  withPlaces,
} from "../testing/urgent-places.ts";

const SETUP_ENDED = 1;
const SESSION_ENDED = 1;
const TRUNK_ORDERED_AGAIN = 1;
const CALLS_OF_TWO_STREAMS = 2 * (CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON);
const CALLS_BEHIND_THE_URGENT_STREAM = CALLS_OF_A_LOCAL_ROUND + TRUNK_ORDERED_AGAIN;
const CALLS =
  CALLS_OF_A_RUN + SETUP_ENDED + SESSION_ENDED + CALLS_OF_TWO_STREAMS + CALLS_BEHIND_THE_URGENT_STREAM;

function benchOfDeath() {
  const world = new FakeWorld();
  const { store, mostAtOnce } = countStreamsAtWork(new MemoryStore(), world);
  const sessions = holdFirstSessionsOf(world, second);
  const isSecondAtWork = async () =>
    (await world.list()).some(({ kind, ref }) => kind === "run" && ref.stream === second);
  return { parts: { store, world, policy: withPlaces(1) }, mostAtOnce, sessions, isSecondAtWork };
}

type Bench = ReturnType<typeof benchOfDeath>;

const workFromUrgentWordToTrunk =
  ({ sessions }: Bench) =>
  async (app: TestApplication) => {
    await plan(app, second, oneStep);
    const news = handNews();
    const working = runUntilIdle(app, news.asked);
    await until(async () => sessions.hasBegun(second) || (await statusOf(app, second)).status === "merged");
    await askUrgent(app);
    news.raise();
    await working;
    await runUntilIdle(app);
  };

describe("the process dying from the word that a stream is urgent until both streams are in the trunk", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const bench = benchOfDeath();
    expect(await callsIn(testApplication(bench.parts), workFromUrgentWordToTrunk(bench))).toBe(CALLS);
    expect(entriesInOrder(testApplication(bench.parts))).toEqual([urgent, second]);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the next one brings both there, one at work at a time, with no attempt spent and one session given up at most",
    async (death) => {
      const bench = benchOfDeath();
      const { parts } = bench;
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([workFromUrgentWordToTrunk(bench)(dying.app), dying.died]);
      if (!(await bench.isSecondAtWork())) await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await stopStrays(survivor);
      await workFromUrgentWordToTrunk(bench)(survivor);

      expect(await statusesOf(survivor, second, urgent)).toEqual(["merged", "merged"]);
      expect(entriesInOrder(survivor)).toHaveLength(2);
      expect(new Set(parts.world.requests.map(({ attempt }) => attempt))).toEqual(new Set([1]));
      const types = [...(await typesOf(survivor, second)), ...(await typesOf(survivor, urgent))];
      expect(types.filter((type) => /Failed|Parked|Retry|CouldNotRun/.test(type))).toEqual([]);
      expect(types.filter((type) => type === "StreamGivingPlace")).toHaveLength(1);
      expect(bench.mostAtOnce()).toBe(1);
    },
  );
});
