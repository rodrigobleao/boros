import { PolicySchema } from "@boros/kernel";
import { expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  kindsInLogOf,
  second,
  workWithRunsHeld,
} from "../../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  REFUSED_OVER_ONE_LINE,
  SHORT_MENDS_LET_IN,
  StoreWhereMendsGoShort,
} from "../../testing/owed-rounds.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../../testing/requests.ts";

const ONE_PLACE = PolicySchema.parse({ ...SHORT_MENDS_LET_IN, maxConcurrentStreams: 1 });

function untilStatus(app: TestApplication, stream: typeof first, status: string): Promise<void> {
  return until(async () => (await statusOf(app, stream)).status === status);
}

it("a stream that waits for the round it owes holds no place, and keeps its turn, so that no other moves the trunk under it", async () => {
  const checks = new ChecksAnsweredByHand();
  const store = new StoreWhereMendsGoShort();
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, policy: ONE_PLACE, checks, store });
  await plan(app, first, oneStep);
  const work = workWithRunsHeld(app);
  await work.endRunOf(first);
  await checks.untilAsked(1);
  checks.answerQuestion(0, REFUSED_OVER_ONE_LINE);
  await work.endRunOf(first);
  await checks.untilAsked(2);
  expect(await statusOf(app, first)).toMatchObject({ status: "checking", oncePassed: "trunk" });

  await plan(app, second, oneStep);
  await work.lookAgain();
  await work.endRunOf(second);
  await checks.untilAsked(3);
  checks.answerQuestion(2);
  await untilStatus(app, second, "integrating");
  await letWorkSettle();
  expect(entriesInOrder(app)).toEqual([]);
  expect((await statusOf(app, second)).status).toBe("integrating");

  checks.passAllFromNowOn();
  await work.working;
  expect(entriesInOrder(app)).toEqual([first, second]);
  expect(await kindsInLogOf(app, first)).not.toContain("StreamRebased");
  expect(await kindsInLogOf(app, second)).toContain("StreamRebased");
});
