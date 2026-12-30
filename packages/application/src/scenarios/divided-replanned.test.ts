import { type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  answerPlanning,
  ask,
  bodiesOf,
  carryingAtMost,
  firstPart,
  fiveSteps,
  secondPart,
  shop,
  streamsIn,
  thirdPart,
} from "../testing/divided.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { statusOf } from "../testing/requests.ts";

const PARTS = [firstPart, secondPart, thirdPart];
const ONE_ATTEMPT = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

const smallerSteps = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ title: `Smaller ${index}`, instructions: `Do ${index}.` }));

function makeSecondPartHard(app: TestApplication, newSteps: number): void {
  app.world.onRun = ({ instructions }) =>
    instructions === "Show the books."
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "done" };
  app.world.onReplan = () => ({ steps: smallerSteps(newSteps), assumptions: [] });
}

async function carryOutWithHardSecondPart(limit: number, newSteps: number, policy: Policy = ONE_ATTEMPT) {
  const app = testApplication({ policy: carryingAtMost(limit, policy) });
  answerPlanning(app, fiveSteps);
  makeSecondPartHard(app, newSteps);
  await ask(app, shop);
  await runUntilIdle(app);
  return app;
}

const openingOf = (app: TestApplication, purpose: "plan" | "replan") =>
  app.world.requests.find((asked) => asked.purpose === purpose)?.brief.opening;

describe("a part of two steps whose first step nothing finished", () => {
  it("is planned again within the limit and reaches the trunk, and then the part after it does", async () => {
    const app = await carryOutWithHardSecondPart(2, 2);

    expect(app.world.log.filter((line) => !line.startsWith("gates"))).toEqual([
      "plan shop",
      "run shop-1 step 0 attempt 1",
      "commit shop-1 step 0",
      "run shop-1 step 1 attempt 1",
      "commit shop-1 step 1",
      "merge shop-1",
      "run shop-2 step 0 attempt 1",
      "replan shop-2",
      "run shop-2 step 0 attempt 1",
      "commit shop-2 step 0",
      "run shop-2 step 1 attempt 1",
      "commit shop-2 step 1",
      "merge shop-2",
      "run shop-3 step 0 attempt 1",
      "commit shop-3 step 0",
      "merge shop-3",
    ]);
    for (const part of PARTS) expect((await statusOf(app, part)).status).toBe("merged");
    expect(await streamsIn(app)).toEqual([shop, ...PARTS]);
  });

  it("has both planners told the limit of the policy, and the second one which part it plans", async () => {
    const app = await carryOutWithHardSecondPart(2, 2);

    expect(openingOf(app, "plan")).toContain(
      "\nA plan of more than 2 steps is cut in its order into streams of at most 2 steps",
    );
    const replan = openingOf(app, "replan");
    expect(replan).toContain("\n\nWhat you plan again is part 2 of 3 of that request, and the other parts");
    expect(replan).toContain("\nThe stream has room for 2 more steps at most: a longer plan is refused");
  });

  it("has its planner told which part it plans also when the limit was taken out after the division", async () => {
    const app = testApplication({ policy: carryingAtMost(2, ONE_ATTEMPT) });
    makeSecondPartHard(app, 3);
    await ask(app, shop, { steps: fiveSteps });
    await runUntilIdle({ ...app, policy: carryingAtMost(undefined, ONE_ATTEMPT) });

    const replan = openingOf(app, "replan");
    expect(replan).toContain("\n\nWhat you plan again is part 2 of 3 of that request, and the other parts");
    expect(replan?.endsWith("\nThe stream has room for 20 more steps at most.")).toBe(true);
    for (const part of PARTS) expect((await statusOf(app, part)).status).toBe("merged");
  });

  it("is left to its analyst, which stops it, when its new plan is longer, with how many steps came and how many may, and is not divided", async () => {
    const app = await carryOutWithHardSecondPart(2, 3);

    const history = await bodiesOf(app, secondPart);
    expect(history.slice(-4)).toEqual([
      {
        type: "ReplanningFailed",
        why: "The new plan has 3 steps, and the policy lets one stream carry 2.",
        usage: app.world.usage,
      },
      expect.objectContaining({ type: "AnalystAskedAtLadderEnd", step: 0 }),
      expect.objectContaining({ type: "AnalystSaidStopAtLadderEnd" }),
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "No try of the step passed.",
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(await statusOf(app, secondPart)).toMatchObject({ at: { plan: fiveSteps.slice(2, 4) } });
    expect(await statusOf(app, thirdPart)).toMatchObject({ status: "parked", reason: "after_ended" });
    expect(await streamsIn(app)).toEqual([shop, ...PARTS]);
  });
});
