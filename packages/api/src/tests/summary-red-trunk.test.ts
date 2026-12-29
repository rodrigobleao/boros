import { WorkSummarySchema } from "@boros/application";
import {
  books,
  breakTrunk,
  maps,
  prices,
  shopWhoseTrunkBreaks,
  type TestApplication,
  testApplication,
  WHAT_VERIFY_PRINTS,
  workAfter,
  workOnRequests,
} from "@boros/application/testing";
import { ActorIdSchema, InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { expect, it } from "vitest";
import { summarizeWork } from "../handlers.ts";

async function askForSummary(app: TestApplication) {
  const reply = await summarizeWork({
    app,
    caller: { kind: "person", id: ActorIdSchema.parse("ana") },
    project: app.projects.all()[0],
    params: {},
    query: {},
    body: undefined,
    idempotencyKey: undefined,
    lastEventId: undefined,
    running: { version: "0.5.0-test", since: InstantSchema.parse(0) },
    onWork: () => {},
  });
  if ("follow" in reply) throw new Error("The summary is no feed.");
  const answered = WorkSummarySchema.parse(JSON.parse(JSON.stringify(reply.body)));
  return { status: reply.status, checksThatRefuseTheTrunk: answered.checksThatRefuseTheTrunk };
}

it("the summary of the API names the check that refuses the trunk by itself and the streams that wait for it, and none once it is over", async () => {
  const parts = shopWhoseTrunkBreaks();
  const { world, clock } = parts;
  const app = testApplication(parts);
  expect(await askForSummary(app)).toEqual({ status: 200, checksThatRefuseTheTrunk: [] });

  breakTrunk(world);
  const since = clock.now();
  await workOnRequests(app, books, maps, prices);
  const red = {
    project: "shop",
    commit: world.trunk,
    gate: "verify",
    since,
    streams: [maps, books, prices],
    detail: WHAT_VERIFY_PRINTS,
  };
  expect((await askForSummary(app)).checksThatRefuseTheTrunk).toEqual([red]);
  expect((await askForSummary(testApplication(parts))).checksThatRefuseTheTrunk).toEqual([red]);

  world.memory.repository.land("build.txt", "works again\n");
  await workAfter({ app, clock }, MS_PER_MINUTE);
  expect((await askForSummary(app)).checksThatRefuseTheTrunk).toEqual([]);
});
