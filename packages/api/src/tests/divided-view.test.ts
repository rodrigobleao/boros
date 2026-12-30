import { streamOf } from "@boros/application";
import {
  carryingAtMost,
  oneStep,
  plan,
  stream,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  workUntilFirstPartRuns,
} from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { StreamViewSchema, viewOf } from "../views.ts";

async function cardNamed(app: TestApplication, name: string) {
  const reading = await streamOf(app, TEST_PROJECT, StreamIdSchema.parse(name));
  if (!reading) throw new Error("The stream was not found.");
  const card = viewOf(reading);
  expect(StreamViewSchema.parse(card)).toEqual(card);
  return card;
}

describe("the card of a request that was divided", () => {
  it("names its parts in order, with no commit and no reason, and the card of a part says which part it is", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    const { finish } = await workUntilFirstPartRuns(app);
    const parts = ["shop-1", "shop-2", "shop-3"];
    const expectCardsToTellOfDivision = async (statuses: readonly string[]) => {
      const original = await cardNamed(app, "shop");
      expect(original).toMatchObject({ status: "divided", parts });
      for (const absent of ["part", "commit", "reason"]) expect(Object.keys(original)).not.toContain(absent);
      for (const [index, name] of parts.entries()) {
        const card = await cardNamed(app, name);
        expect(card.status).toBe(statuses[index]);
        expect(card.part).toEqual({ original: "shop", number: index + 1, count: 3 });
        expect(Object.keys(card)).not.toContain("parts");
      }
    };
    await expectCardsToTellOfDivision(["running", "ready", "ready"]);
    await finish();
    await expectCardsToTellOfDivision(["merged", "merged", "merged"]);
  });

  it("has a key for neither on a stream that was carried whole", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await plan(app, stream, oneStep);
    const keys = Object.keys(await cardNamed(app, "stream-1"));
    expect(keys).not.toContain("parts");
    expect(keys).not.toContain("part");
  });
});
