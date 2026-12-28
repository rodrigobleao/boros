import { runUntilIdle } from "@boros/application";
import { TEST_PROJECT, testApplication } from "@boros/application/testing";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { overview, RequestSchema, submit } from "../../commands/commands.ts";
import { CLOCK } from "../../commands/compose.ts";

const intent = "Sell books in the shop.";
const oneStep = [{ title: "Add the model", instructions: "Create the book model." }];
const twoSteps = [...oneStep, { title: "Add the endpoint", instructions: "Expose the books." }];

describe("the overview of a stream that passed its forecast", () => {
  it("says that its analyst is asked, at which step, and for which runtime when that one is on hold", async () => {
    const app = testApplication({ clock: CLOCK });
    const until = InstantSchema.parse(Date.now() + 60_000);
    app.world.usage = { ...NO_USAGE, costMicroUsd: 1_000_000 };
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "earlier", steps: oneStep }));
    await runUntilIdle(app);
    app.world.usage = { ...NO_USAGE, costMicroUsd: 5_000_000 };
    app.world.onAnalyze = () => ({ kind: "postponed", until, why: "Out of quota." });
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent, stream: "books", steps: twoSteps }));

    await runUntilIdle(app);
    const waits = `waiting for fake until ${new Date(until).toISOString()}: Out of quota.`;
    expect(await overview(app)).toEqual([
      expect.stringContaining("earlier  merged"),
      expect.stringContaining(
        `books  asking the analyst, as it passed its forecast, step 2 of 2, ${waits}  (`,
      ),
    ]);
  });
});
