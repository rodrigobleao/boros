import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const START_MS = 1_000;
const DEAD_FOR_MS = 5 * MS_PER_MINUTE;
const CALLS = CALLS_OF_A_STEP + CALLS_OF_A_LOCAL_ROUND + CALLS_FROM_THE_TRUNK_ON;
const CALLS_UP_TO_THE_ROUND_OUT_OF_TIME = CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND;
const ASKED_AGAIN_ONCE = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });

function benchWhoseFirstRoundLasts() {
  const [store, world, clock] = [new MemoryStore(), new FakeWorld(), handClock(START_MS)];
  world.onGate = (_gate, _seen, { ref }) =>
    ref.id === world.rounds[0]?.ref.id ? { kind: "lasted", printed: "still at it" } : { kind: "passed" };
  const startBoros = (ids: string, over: WorkStore = store) =>
    testApplication({ store: over, world, clock, policy: ASKED_AGAIN_ONCE, ids: sequentialIds(ids) });
  return { store, world, clock, startBoros };
}

async function carryOutWork(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function readWhatCameOf(app: TestApplication) {
  return {
    types: (await historyOf(app, stream)).map(({ body }) => body.type),
    status: (await statusOf(app, stream)).status,
    check: await app.store.transaction((tx) => tx.lastCheckOutOfTime()),
  };
}

async function readWhatSparedLifeLeaves() {
  const app = benchWhoseFirstRoundLasts().startBoros("first");
  await carryOutWork(app);
  return readWhatCameOf(app);
}

function dieRightAfterNote(store: MemoryStore) {
  const { promise: died, resolve: die } = Promise.withResolvers<void>();
  const transaction: WorkStore["transaction"] = async (work) => {
    let hasNoted = false;
    const value = await store.transaction((tx) =>
      work({
        ...tx,
        noteCheckOutOfTime: (check) => {
          hasNoted = true;
          return tx.noteCheckOutOfTime(check);
        },
      }),
    );
    if (!hasNoted) return value;
    die();
    return new Promise<never>(() => {});
  };
  return { died, store: { transaction, close: () => store.close() } };
}

describe("the process dying around the note of a round that ran out of time", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const { startBoros } = benchWhoseFirstRoundLasts();
    expect(await callsIn(startBoros("first"), carryOutWork)).toBe(CALLS);
    const lived = await readWhatSparedLifeLeaves();
    expect(lived).toMatchObject({ status: "merged", check: { at: START_MS } });
    expect(lived.types.filter((type) => type === "GatesAskedAgain")).toHaveLength(1);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the round is noted once, and the stream ends as one that lived",
    async (death) => {
      const { world, clock, startBoros } = benchWhoseFirstRoundLasts();
      const dying = mortal(startBoros("first"), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      clock.advance(DEAD_FOR_MS);
      const survivor = startBoros("second");
      await runUntilIdle(survivor);
      const wasNoted = death.atCall > CALLS_UP_TO_THE_ROUND_OUT_OF_TIME;
      const at = wasNoted ? START_MS : START_MS + DEAD_FOR_MS;
      const { types, status } = await readWhatSparedLifeLeaves();
      const round = world.rounds[0]?.ref;
      expect(await readWhatCameOf(survivor)).toEqual({ types, status, check: { round, at } });
    },
  );

  it("right after the note, before the round is reported: the round found again is the one that is kept", async () => {
    const { store, world, clock, startBoros } = benchWhoseFirstRoundLasts();
    const dying = dieRightAfterNote(store);
    const first = startBoros("first", dying.store);
    await plan(first, stream, oneStep);
    void runUntilIdle(first);
    await dying.died;
    expect((await readWhatCameOf(startBoros("reader"))).types.at(-1)).toBe("RunSucceeded");

    clock.advance(DEAD_FOR_MS);
    const survivor = startBoros("second");
    await runUntilIdle(survivor);
    const { types, status } = await readWhatSparedLifeLeaves();
    const [round, again] = world.rounds.map(({ ref }) => ref);
    expect(again).toEqual(round);
    expect(await readWhatCameOf(survivor)).toEqual({ types, status, check: { round, at: START_MS } });
  });
});
