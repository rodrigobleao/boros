import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { type FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  EVERY_RUNG,
  IN_COMMANDS,
  IN_THE_MODEL,
  LINE_OF_EACH_RUN,
  NOTES,
  worldWhoseRunsTake,
} from "../testing/past-limit.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const PLANNER_RUN = 1;
const RUNS_WHOSE_WORK_ENTERS_THE_TRUNK = 2;
const CALLS_WHEN_IT_GOES_ON = CALLS_OF_A_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_WHEN_PLANNED_AGAIN =
  CALLS_OF_A_RUN + CALLS_OF_LOOKING_FOR_A_GUIDE + PLANNER_RUN + 2 * CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

const purposesOf = (world: FakeWorld) => world.requests.map(({ purpose }) => purpose);

describe.each([
  {
    path: "whose step goes on",
    first: IN_COMMANDS,
    calls: CALLS_WHEN_IT_GOES_ON,
    purposes: ["implement", "implement"],
    follows: "StepRetryGranted",
  },
  {
    path: "whose step is planned again",
    first: IN_THE_MODEL,
    calls: CALLS_WHEN_PLANNED_AGAIN,
    purposes: ["implement", "replan", "implement", "implement"],
    follows: "ReplanningStarted",
  },
])("the process dying at any call, with a run past its time limit $path", (expected) => {
  const { first, calls, purposes, follows } = expected;

  it("dies at every call that the work makes: none is left out", async () => {
    const world = worldWhoseRunsTake(first);
    expect(await callsIn(testApplication({ world, policy: EVERY_RUNG }), work)).toBe(calls);
    expect(purposesOf(world)).toEqual(purposes);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process ends as one that lived, and pays for no session twice",
    async (death) => {
      const world = worldWhoseRunsTake(first);
      const parts = { store: new MemoryStore(), world, policy: EVERY_RUNG };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([work(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      const events = (await historyOf(survivor, stream)).map(({ body }) => body);
      expect(events.slice(1, 4)).toMatchObject([
        { type: "RunStarted", attempt: 1 },
        { type: "RunPastLimit", attempt: 1 },
        { type: follows },
      ]);
      expect(events.filter(({ type }) => type === "RunPastLimit")).toHaveLength(1);
      expect(purposesOf(world)).toEqual(purposes);
      expect(world.requests.map(({ attempt }) => attempt)).toEqual(purposes.map(() => 1));
      expect(world.memory.trunkFile(NOTES)).toBe(LINE_OF_EACH_RUN.repeat(RUNS_WHOSE_WORK_ENTERS_THE_TRUNK));
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
