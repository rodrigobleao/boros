import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { eventTypesOf, waiting } from "../testing/after.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_PLANNING, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import {
  answerPlanning,
  ask,
  askOneStepAfter,
  carryingAtMost,
  firstPart,
  firstTwoSteps,
  secondPart,
  shop,
  streamsIn,
} from "../testing/divided.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, statusOf } from "../testing/requests.ts";

const PARTS = [firstPart, secondPart];
const STEPS_OF_ALL = firstTwoSteps.length + oneStep.length;
const STREAMS_THAT_ENTER = PARTS.length + [waiting].length;
const CALLS_OF_THE_WHOLE =
  CALLS_OF_A_PLANNING + STEPS_OF_ALL * CALLS_OF_A_STEP + STREAMS_THAT_ENTER * CALLS_FROM_THE_TRUNK_ON;

const newParts = () => ({
  store: new MemoryStore(),
  world: new FakeWorld(),
  policy: carryingAtMost(1),
});

async function askBoth(app: TestApplication): Promise<void> {
  answerPlanning(app, firstTwoSteps);
  await ask(app, shop);
  await askOneStepAfter(app, waiting, [shop]);
  expect((await statusOf(app, shop)).status).toBe("queued");
}

describe("the process dying around the division of a plan, with a stream that waits on the one divided", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication(newParts());
    await askBoth(app);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_OF_THE_WHOLE);
  });

  it.each(everyDeath(CALLS_OF_THE_WHOLE))(
    "at call $atCall, $moment it took effect: leaves the stream undivided or with all its parts, and a new process ends the same",
    async (death) => {
      const parts = newParts();
      const first = testApplication({ ...parts, ids: sequentialIds("first") });
      await askBoth(first);
      const dying = mortal(first, death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const left = testApplication({ ...parts, ids: sequentialIds("second") });
      const isDivided = (await statusOf(left, shop)).status === "divided";
      expect(await streamsIn(left)).toEqual([shop, waiting, ...(isDivided ? PARTS : [])]);

      await runUntilIdle(left);
      expect(await streamsIn(left)).toEqual([shop, waiting, ...PARTS]);
      expect(await statusOf(left, shop)).toStrictEqual({ status: "divided", parts: PARTS });
      for (const id of [...PARTS, waiting]) {
        expect((await statusOf(left, id)).status).toBe("merged");
        expect((await eventTypesOf(left, id)).filter((type) => type === "StreamPlanned")).toHaveLength(1);
      }
      expect(parts.world.log.filter((line) => line.startsWith("merge "))).toEqual(
        [...PARTS, waiting].map((id) => `merge ${id}`),
      );
      const ofOriginal = parts.world.log.filter((line) => line.split(" ").includes(shop));
      expect(new Set(ofOriginal)).toEqual(new Set(["plan shop"]));
      expect(parts.world.notices.filter(({ stream }) => stream === shop)).toEqual([]);
    },
  );
});
