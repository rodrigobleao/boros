import type { Plan } from "@boros/kernel";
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
  bodiesOf,
  carryingAtMost,
  firstPart,
  firstTwoSteps,
  secondPart,
  shop,
  streamsIn,
  threeSteps,
} from "../testing/divided.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, statusOf } from "../testing/requests.ts";

const PARTS = [firstPart, secondPart];
const STREAMS_THAT_ENTER = PARTS.length + [waiting].length;
const callsOfTheWhole = (plan: Plan) =>
  CALLS_OF_A_PLANNING +
  (plan.length + oneStep.length) * CALLS_OF_A_STEP +
  STREAMS_THAT_ENTER * CALLS_FROM_THE_TRUNK_ON;

const [model, endpoint, page] = threeSteps;
const DIVISIONS = [
  { what: "one step each", limit: 1, plan: firstTwoSteps, plansOfParts: [[model], [endpoint]] },
  { what: "two steps and one", limit: 2, plan: threeSteps, plansOfParts: [[model, endpoint], [page]] },
];

const newPartsUnder = (limit: number) => ({
  store: new MemoryStore(),
  world: new FakeWorld(),
  policy: carryingAtMost(limit),
});

async function askBoth(app: TestApplication, plan: Plan): Promise<void> {
  answerPlanning(app, plan);
  await ask(app, shop);
  await askOneStepAfter(app, waiting, [shop]);
  expect((await statusOf(app, shop)).status).toBe("queued");
}

describe.each(DIVISIONS)(
  "the process dying around the division of a plan into parts of $what, with a stream that waits on the one divided",
  ({ limit, plan, plansOfParts }) => {
    it("dies at every call that the work makes: none is left out", async () => {
      const app = testApplication(newPartsUnder(limit));
      await askBoth(app, plan);
      expect(await callsIn(app, runUntilIdle)).toBe(callsOfTheWhole(plan));
    });

    it.each(everyDeath(callsOfTheWhole(plan)))(
      "at call $atCall, $moment it took effect: leaves the stream undivided or with all its parts, and a new process ends the same",
      async (death) => {
        const parts = newPartsUnder(limit);
        const first = testApplication({ ...parts, ids: sequentialIds("first") });
        await askBoth(first, plan);
        const dying = mortal(first, death);
        await Promise.race([runUntilIdle(dying.app), dying.died]);
        await dying.atRest();

        const left = testApplication({ ...parts, ids: sequentialIds("second") });
        const isDivided = (await statusOf(left, shop)).status === "divided";
        expect(await streamsIn(left)).toEqual([shop, waiting, ...(isDivided ? PARTS : [])]);

        await runUntilIdle(left);
        expect(await streamsIn(left)).toEqual([shop, waiting, ...PARTS]);
        expect(await statusOf(left, shop)).toStrictEqual({ status: "divided", parts: PARTS });
        const openings = await Promise.all(PARTS.map(async (part) => (await bodiesOf(left, part))[0]));
        expect(openings).toMatchObject(plansOfParts.map((steps) => ({ type: "StreamPlanned", plan: steps })));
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
  },
);
