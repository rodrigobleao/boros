import { type Plan, PlanSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { eventTypesOf } from "../testing/after.ts";
import {
  answerPlanning,
  ask,
  bodiesOf,
  carryingAtMost,
  firstPart,
  fiveSteps,
  secondPart,
  shop,
  storeWithTransactions,
  streamsIn,
  thirdPart,
} from "../testing/divided.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf } from "../testing/requests.ts";

const PARTS = [firstPart, secondPart, thirdPart];
const LONGEST_PLAN = 20;
const HIGHEST_LIMIT = 5;
const everyNumberUpTo = (highest: number) => Array.from({ length: highest }, (_, index) => index + 1);

const planOf = (steps: number): Plan =>
  PlanSchema.parse(
    everyNumberUpTo(steps).map((step) => ({ title: `Step ${step}`, instructions: `Do ${step}.` })),
  );

async function openingsOfParts(app: TestApplication) {
  const [, ...parts] = await streamsIn(app);
  const bodies = await Promise.all(parts.map((part) => bodiesOf(app, part)));
  const openings = bodies.map(([opening]) => {
    if (opening?.type !== "StreamPlanned") throw new Error("A part was opened without its plan.");
    return opening;
  });
  return { parts, openings };
}

const WAYS_TO_A_PLAN = [
  {
    way: "that a planner wrote",
    askWith: async (app: TestApplication, steps: Plan) => {
      answerPlanning(app, steps);
      await ask(app, shop);
    },
  },
  {
    way: "that a request brought",
    askWith: (app: TestApplication, steps: Plan) => ask(app, shop, { steps }),
  },
];

describe.each(WAYS_TO_A_PLAN)("a plan $way, cut by the limit", ({ askWith }) => {
  it("goes to the trunk as streams of 2, 2 and 1 steps when it has 5 and the limit is 2", async () => {
    const app = testApplication({ policy: carryingAtMost(2) });
    await askWith(app, fiveSteps);
    await runUntilIdle(app);

    expect((await bodiesOf(app, shop)).at(-1)).toStrictEqual({
      type: "StreamDivided",
      parts: PARTS,
      stepsOfParts: [2, 2, 1],
    });
    const { parts, openings } = await openingsOfParts(app);
    expect(parts).toEqual(PARTS);
    expect(openings.map((opening) => opening.plan)).toStrictEqual([
      fiveSteps.slice(0, 2),
      fiveSteps.slice(2, 4),
      fiveSteps.slice(4),
    ]);
    expect(app.world.log.filter((line) => /^(commit|merge) /.test(line))).toEqual([
      "commit shop-1 step 0",
      "commit shop-1 step 1",
      "merge shop-1",
      "commit shop-2 step 0",
      "commit shop-2 step 1",
      "merge shop-2",
      "commit shop-3 step 0",
      "merge shop-3",
    ]);
  });

  it.each(everyNumberUpTo(HIGHEST_LIMIT))(
    "is the plans of its parts joined, each part after the one before it, for 1 to 20 steps under a limit of %s",
    async (limit) => {
      for (const count of everyNumberUpTo(LONGEST_PLAN)) {
        const app = testApplication({ policy: carryingAtMost(limit) });
        const steps = planOf(count);
        await askWith(app, steps);
        await runUntilIdle(app);

        const { parts, openings } = await openingsOfParts(app);
        if (count <= limit) {
          expect(parts).toEqual([]);
          expect(await statusOf(app, shop)).toMatchObject({ status: "merged" });
          continue;
        }
        expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts });
        expect(openings.flatMap((opening) => opening.plan)).toStrictEqual(steps);
        expect(openings.map(({ after }) => after)).toStrictEqual([
          undefined,
          ...parts.slice(0, -1).map((part) => [part]),
        ]);
        for (const part of parts) expect((await statusOf(app, part)).status).toBe("merged");
      }
    },
  );
});

describe("the names of the parts of a request with a long name, whose steps are numbered in two digits and its parts in one", () => {
  const original = StreamIdSchema.parse("b".repeat(63));
  const startOfFirstSet = "b".repeat(62);
  const startOfSecondSet = "b".repeat(60);

  it("are free when one of the names it wants is taken", async () => {
    const app = testApplication({ policy: carryingAtMost(2) });
    const taken = StreamIdSchema.parse(`${startOfFirstSet}-3`);
    await plan(app, taken, oneStep, "plan-the-taken-name");
    expect((await ask(app, original, { steps: planOf(10) })).kind).toBe("accepted");

    const parts = [1, 2, 3, 4, 5].map((number) => `${startOfSecondSet}-2-${number}`);
    expect(await statusOf(app, original)).toStrictEqual({ status: "divided", parts });
    expect(await streamsIn(app)).toEqual([taken, original, ...parts]);
  });
});

describe("a limit that is lowered between the division and the opening of its parts", () => {
  function applicationWhoseLimitFallsAfterDivision() {
    const store = new MemoryStore();
    let limit = 2;
    const app = testApplication({
      store: storeWithTransactions(store, (tx) => ({
        ...tx,
        append: async (events) => {
          await tx.append(events);
          if (events.some(({ body }) => body.type === "StreamDivided")) limit = 1;
        },
      })),
    });
    return {
      ...app,
      get policy() {
        return carryingAtMost(limit);
      },
    };
  }

  it("leaves the parts with the steps that the division says, and none is divided again", async () => {
    const app = applicationWhoseLimitFallsAfterDivision();
    await ask(app, shop, { steps: fiveSteps });
    expect(app.policy.maxStepsPerStream).toBe(1);
    const { openings } = await openingsOfParts(app);
    expect(openings.map((opening) => opening.plan.length)).toEqual([2, 2, 1]);

    await runUntilIdle(app);
    expect(await streamsIn(app)).toEqual([shop, ...PARTS]);
    for (const part of PARTS) {
      expect(await eventTypesOf(app, part)).not.toContain("StreamDivided");
      expect((await statusOf(app, part)).status).toBe("merged");
    }
  });
});
