import { MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { expect, it } from "vitest";
import { reportOf } from "../reports/report.ts";
import { first, second, third } from "../testing/entry-line.ts";
import { historyOf } from "../testing/requests.ts";
import { openWithFirstAtForge } from "../testing/rounds-in-line.ts";

it("the report of a log that boros wrote tells the hour a round was held back from its minutes at the forge", async () => {
  const shop = await openWithFirstAtForge();
  await shop.letTimePass(60 * MS_PER_MINUTE);
  shop.checks.jobsOf.set(first, "no_job_waits").set(second, "job_waits");
  await shop.letTimePass(15 * MS_PER_SECOND);
  expect(shop.sent()).toEqual([first, second]);
  await shop.letTimePass(5 * MS_PER_MINUTE);
  shop.checks.answerLastRoundOf(second);
  await shop.lookAgain();

  const roundsOf = async (stream: typeof first) =>
    reportOf([await historyOf(shop.app, stream)]).roundsOfRemoteChecks;
  expect(await roundsOf(second)).toEqual({
    sent: 1,
    medianMsToBeSent: 60 * MS_PER_MINUTE + 15 * MS_PER_SECOND,
    medianMsAtForge: 5 * MS_PER_MINUTE,
  });
  expect(await roundsOf(first)).toEqual({ sent: 1, medianMsToBeSent: 0 });
  expect(await roundsOf(third)).toBeUndefined();
});
