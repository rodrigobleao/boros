import { describe, expect, it } from "vitest";
import { askForWork, WorkRequestSchema } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { named } from "../../testing/after.ts";
import { ana, answerPlanning, bodiesOf, shop } from "../../testing/divided.ts";
import { testApplication } from "../../testing/fakes.ts";
import { FORECAST_OF_TEST_POLICY } from "../../testing/projects.ts";
import { oneStep, plan, tell } from "../../testing/requests.ts";

const intent = "Sell books, as asked before.";

async function applicationWithCancelledStream() {
  const app = testApplication({});
  await plan(app, named, oneStep);
  await tell(app, named, { type: "CancelStream", why: "The setup was broken." });
  return app;
}

describe("a request that replaces a cancelled stream which nobody waited for", () => {
  it.each([
    {
      asked: "with its steps",
      steps: { steps: oneStep },
      opening: { type: "StreamPlanned", intent, plan: oneStep, forecast: FORECAST_OF_TEST_POLICY },
    },
    { asked: "with none", steps: {}, opening: { type: "StreamOpened", intent } },
  ])("says which one in its first event when it is asked $asked", async ({ steps, opening }) => {
    const app = await applicationWithCancelledStream();
    const request = WorkRequestSchema.parse({ intent, stream: shop, replaces: named, ...steps });

    expect((await askForWork(app, ana, request)).result.kind).toBe("accepted");

    expect(await bodiesOf(app, shop)).toStrictEqual([{ ...opening, replaces: named }]);
  });

  it("says it once: the plan that boros then writes for it does not", async () => {
    const app = await applicationWithCancelledStream();
    answerPlanning(app, oneStep);
    await askForWork(app, ana, WorkRequestSchema.parse({ intent, stream: shop, replaces: named }));
    await runUntilIdle(app);

    const bodies = await bodiesOf(app, shop);
    expect(bodies.filter((body) => "replaces" in body).map(({ type }) => type)).toEqual(["StreamOpened"]);
    expect(bodies.map(({ type }) => type)).toContain("StreamPlanned");
  });
});
