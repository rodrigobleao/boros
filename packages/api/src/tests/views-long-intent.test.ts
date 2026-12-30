import { streamOf } from "@boros/application";
import {
  oneStep,
  plan,
  stream,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { expect, it } from "vitest";
import { StreamViewSchema, viewOf } from "../views.ts";

async function readStreamOf(app: TestApplication) {
  const reading = await streamOf(app, TEST_PROJECT, stream);
  if (!reading) throw new Error("The stream was not found.");
  return reading;
}

it("the view of a stream shows the first 2,000 characters of a longer intent, and its events hold it whole", async () => {
  const intent = `${"x".repeat(2_000)} It is done when a book is sold.`;
  const app = testApplication({});
  await plan(app, stream, oneStep, "plan-long", intent);
  const reading = await readStreamOf(app);

  const view = viewOf(reading);
  expect(view.intent).toBe(`${"x".repeat(1_994)} [cut]`);
  expect(StreamViewSchema.parse(view)).toEqual(view);
  expect(reading.history[0]?.body).toMatchObject({ intent });
});

it("the view of a stream whose log does not begin with its request has no key for an intent", async () => {
  const asked = testApplication({});
  await plan(asked, stream, oneStep);
  const [first] = (await readStreamOf(asked)).history;
  if (!first) throw new Error("The stream has no event.");
  const app = testApplication({});
  await app.store.transaction((tx) => tx.append([{ meta: first.meta, body: { type: "EntryGatesAwaited" } }]));

  const view = viewOf(await readStreamOf(app));
  expect(StreamViewSchema.parse(view)).toEqual(view);
  expect(Object.keys(view)).toContain("title");
  expect(Object.keys(view)).not.toContain("intent");
});
