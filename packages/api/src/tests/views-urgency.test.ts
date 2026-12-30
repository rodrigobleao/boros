import { runUntilIdle, streamOf } from "@boros/application";
import {
  oneStep,
  plan,
  stream,
  TEST_PROJECT,
  type TestApplication,
  tell,
  testApplication,
  until,
} from "@boros/application/testing";
import { ActorIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { viewOf } from "../views.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const ci = { kind: "service", id: ActorIdSchema.parse("ci") } as const;

async function cancelledWhileItWaited(): Promise<TestApplication> {
  const app = testApplication({});
  await plan(app, stream, oneStep);
  await tell(app, stream, cancel);
  return app;
}

async function cancelledWhileAtWork(): Promise<TestApplication> {
  const app = testApplication({});
  app.world.onRun = () => new Promise(() => {});
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(() => app.world.requests.length === 1);
  await tell(app, stream, cancel);
  await working;
  return app;
}

describe("the card of a cancelled stream of which urgency was said", () => {
  it.each([
    ["waited", cancelledWhileItWaited],
    ["was at work", cancelledWhileAtWork],
  ])(
    "names whoever cancelled it while it %s, not who spoke of urgency around the park",
    async (_when, stopped) => {
      const reading = await streamOf(await stopped(), TEST_PROJECT, stream);
      const park = reading?.history.at(-1);
      if (!reading || park?.body.type !== "StreamParked") throw new Error("The stream was not parked.");
      const { cancelledBy } = viewOf(reading);
      expect(cancelledBy).toMatchObject({ kind: "person" });
      const spoken = (["UrgencySaid", "UrgencyTakenBack"] as const).map((type) => ({
        meta: { ...park.meta, actor: ci },
        body: { type },
      }));
      const history = [...reading.history.slice(0, -1), ...spoken, park, ...spoken];
      expect(viewOf({ ...reading, history })).toMatchObject({ status: "parked", cancelledBy });
    },
  );
});
