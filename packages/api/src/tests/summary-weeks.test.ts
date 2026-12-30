import { LookSchema, WorkSummarySchema } from "@boros/application";
import {
  findingOfWeek,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { ActorIdSchema, InstantSchema, NO_USAGE } from "@boros/kernel";
import { expect, it } from "vitest";
import { summarizeWork } from "../handlers.ts";

const page = { claim: "They batch.", quote: "Batching keeps it short.", address: "https://example.com/q" };
const question = "How do others keep a queue short?";
const asks = findingOfWeek({ question });
const week = {
  kind: "read",
  since: 1_000,
  until: 2_000,
  checks: { kind: "told", each: [{ kind: "did_not_run", name: "audit", why: "no_machine" }] },
  streams: 1,
  wentWorst: [{ stream: "books", timesTheMiddle: 1.5, personActs: 1 }],
  wentWell: [],
  findings: [asks],
  unexplained: [],
  trends: [],
};

const lookThatCameTo = (app: TestApplication, run: string, told: object) =>
  LookSchema.parse({
    run,
    organization: TEST_PROJECT.organization,
    project: TEST_PROJECT.id,
    recordedAt: app.clock.now(),
    usage: NO_USAGE,
    ending: "answered",
    opened: [],
    ...told,
  });

it("the summary of the API shows the weekly readings apart from the daily ones, with what the pages say under a finding", async () => {
  const app = testApplication({});
  const research = { kind: "answered", until: week.until, pages: [{ ...page, question }] };
  await app.store.transaction(async (tx) => {
    await tx.recordLook(lookThatCameTo(app, "propose-week-1", { week }));
    await tx.recordLook(lookThatCameTo(app, "propose-week-2", { research }));
  });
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
  expect(answered.readings).toEqual([]);
  expect(answered.weeklyReadings).toEqual([
    { ...week, findings: [{ ...asks, research: { kind: "answered", pagesSay: [page] } }] },
  ]);
});
