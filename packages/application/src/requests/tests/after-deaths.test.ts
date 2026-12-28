import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { askStreamAfter, eventTypesOf, named, parksOf, waiting } from "../../testing/after.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, NO_REPLAN_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, plan, statusOf, tell, twoSteps } from "../../testing/requests.ts";

const ATTEMPTS_AT_THE_STEP = 2;
const ROUNDS_OF_EACH_ATTEMPT = 2;
const ANALYST_RUN = 1;
const NOTICES_OF_BOTH_ENDS = 2;
const CALLS_OF_EACH_ATTEMPT = CALLS_OF_A_RUN + ROUNDS_OF_EACH_ATTEMPT * CALLS_OF_A_LOCAL_ROUND;
const CALLS_UNTIL_BOTH_ENDS_ARE_TOLD =
  ATTEMPTS_AT_THE_STEP * CALLS_OF_EACH_ATTEMPT + ANALYST_RUN + NOTICES_OF_BOTH_ENDS;

const CALLS_UNTIL_BOTH_ARE_MERGED =
  (oneStep.length + twoSteps.length) * CALLS_OF_A_STEP + NOTICES_OF_BOTH_ENDS * CALLS_FROM_THE_TRUNK_ON;

function worldWhoseGatesRefuse(): FakeWorld {
  const world = new FakeWorld();
  world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
  return world;
}

async function askBoth(app: TestApplication): Promise<void> {
  await plan(app, named, oneStep);
  await askStreamAfter(app, waiting, [named]);
}

describe("the process dying around the pass that parks a stream because the one it names has ended", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ world: worldWhoseGatesRefuse(), policy: NO_REPLAN_POLICY });
    const calls = await callsIn(app, async (living) => {
      await askBoth(living);
      await runUntilIdle(living);
    });
    expect(calls).toBe(CALLS_UNTIL_BOTH_ENDS_ARE_TOLD);
  });

  it.each(everyDeath(CALLS_UNTIL_BOTH_ENDS_ARE_TOLD))(
    "at call $atCall, $moment it took effect: a new process parks it once, tells its end and never starts it",
    async (death) => {
      const parts = { store: new MemoryStore(), world: worldWhoseGatesRefuse(), policy: NO_REPLAN_POLICY };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await askBoth(dying.app);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await parksOf(survivor, named)).toMatchObject([{ reason: "attempts_exhausted" }]);
      expect(await eventTypesOf(survivor, waiting)).toEqual(["StreamPlanned", "StreamParked"]);
      expect(await parksOf(survivor, waiting)).toStrictEqual([
        {
          type: "StreamParked",
          reason: "after_ended",
          detail: "The stream named-first, which this one was to come after, is parked.",
          cameAfter: named,
        },
      ]);
      const told = parts.world.notices.filter(({ stream }) => stream === waiting);
      expect(new Set(told.map(({ id }) => id)).size).toBe(1);
      expect(told.every(({ reason }) => reason === "after_ended")).toBe(true);
      expect(parts.world.log.filter((line) => line.split(" ").includes(waiting))).toEqual([]);
    },
  );
});

type Parts = Pick<Parameters<typeof testApplication>[0], "store" | "world" | "policy">;

async function parkBothThenResumeNamed(parts: Parts & { readonly world: FakeWorld }): Promise<void> {
  const app = testApplication({ ...parts, ids: sequentialIds("before") });
  await askBoth(app);
  await runUntilIdle(app);
  expect(await parksOf(app, waiting)).toMatchObject([{ reason: "after_ended" }]);
  parts.world.onGates = () => ({ kind: "passed" });
  await tell(app, named, { type: "ResumeStream" });
}

describe("the process dying around the pass that takes a stream up because the one it names was taken up", () => {
  const newParts = () => ({
    store: new MemoryStore(),
    world: worldWhoseGatesRefuse(),
    policy: NO_REPLAN_POLICY,
  });

  it("dies at every call that the work makes: none is left out", async () => {
    const parts = newParts();
    await parkBothThenResumeNamed(parts);
    const calls = await callsIn(testApplication({ ...parts, ids: sequentialIds("first") }), runUntilIdle);
    expect(calls).toBe(CALLS_UNTIL_BOTH_ARE_MERGED);
  });

  it.each(everyDeath(CALLS_UNTIL_BOTH_ARE_MERGED))(
    "at call $atCall, $moment it took effect: a new process takes it up no second time, and both are merged",
    async (death) => {
      const parts = newParts();
      await parkBothThenResumeNamed(parts);
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect((await eventTypesOf(survivor, waiting)).slice(0, 4)).toEqual([
        "StreamPlanned",
        "StreamParked",
        "StreamResumed",
        "RunStarted",
      ]);
      const steering = (await eventTypesOf(survivor, waiting)).filter((type) =>
        ["StreamParked", "StreamResumed"].includes(type),
      );
      expect(steering).toEqual(["StreamParked", "StreamResumed"]);
      for (const id of [named, waiting]) expect((await statusOf(survivor, id)).status).toBe("merged");
    },
  );
});
