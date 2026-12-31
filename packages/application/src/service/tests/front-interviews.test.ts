import { InstantSchema, MS_PER_DAY, OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import type { InterviewEntry } from "../../requests/interview-home.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  interviewAcceptanceEntry,
  interviewAnswerEntry,
  interviewIn,
  interviewNamed,
  interviewRunEntry,
  keepInterviewEntries,
} from "../../testing/kept-interviews.ts";
import { reportOn, summaryOver } from "../front.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const NOW = InstantSchema.parse(3 * MS_PER_DAY);
const A_DAY_AGO = InstantSchema.parse(2 * MS_PER_DAY);
const JUST_BEFORE_THAT = InstantSchema.parse(2 * MS_PER_DAY - 1);
const NO_LOOK = { runs: 0, askedForWork: 0, usage: { costMicroUsd: 0 } };

const COMMAND = "Paint the zeppelin with marmalade before the walrus wakes";
const WORDS_OF_THE_COMMAND = ["paint", "zeppelin", "marmalade", "walrus", "wakes"];

const orders = interviewNamed("orders");
const ordersAgain = interviewNamed("orders-again");
const refunds = interviewNamed("refunds");
const prices = interviewNamed("prices");

const lastRunOfOrders = interviewRunEntry("interview-orders-2", { keptAt: A_DAY_AGO, costMicroUsd: 10 });

const ENTRIES_OF_THE_SHOP: readonly InterviewEntry[] = [
  interviewRunEntry("interview-orders-1", { keptAt: JUST_BEFORE_THAT, costMicroUsd: 1 }),
  lastRunOfOrders,
  lastRunOfOrders,
  interviewAnswerEntry({ interview: orders, keptAt: A_DAY_AGO, commandAsTyped: COMMAND }),
  interviewRunEntry("interview-refunds-1", { interview: refunds, keptAt: NOW, costMicroUsd: 100 }),
  interviewRunEntry("interview-prices-1", { interview: prices, keptAt: NOW, costMicroUsd: 1_000 }),
  interviewAnswerEntry({ interview: prices, keptAt: NOW, commandAsTyped: COMMAND, shown: COMMAND }),
  interviewAcceptanceEntry({
    interview: prices,
    keptAt: NOW,
    wordsForPoints: [{ point: "d1", words: COMMAND }],
  }),
  interviewRunEntry("interview-orders-again-1", {
    interview: ordersAgain,
    keptAt: NOW,
    costMicroUsd: 10_000,
  }),
  interviewAnswerEntry({
    interview: ordersAgain,
    keptAt: NOW,
    commandAsTyped: COMMAND,
    goesOnFrom: { kind: "correction", answer: orders },
  }),
];

const ENTRIES_OF_OTHERS: readonly InterviewEntry[] = [
  interviewRunEntry("interview-orders-1", {
    project: ProjectIdSchema.parse("blog"),
    keptAt: NOW,
    costMicroUsd: 100_000,
  }),
  interviewRunEntry("interview-orders-1", {
    organization: OrganizationIdSchema.parse("rival"),
    keptAt: NOW,
    costMicroUsd: 1_000_000,
  }),
];

async function applicationThatHoldsInterviews() {
  const app = testApplication({ clock: handClock(NOW) });
  await keepInterviewEntries(app.store, ...ENTRIES_OF_THE_SHOP, ...ENTRIES_OF_OTHERS);
  return app;
}

describe("the interviews that the store holds, in the report and the summary of a project", () => {
  it("are in the total of the project, each run once, whatever became of its interview", async () => {
    const app = await applicationThatHoldsInterviews();
    const report = await reportOn(app, TEST_PROJECT);
    expect(report).toMatchObject({ streams: 0, looks: NO_LOOK });
    expect(report.usage).toEqual({
      inputTokens: 5_000,
      cacheWriteTokens: 1_000,
      cacheReadTokens: 15_000,
      outputTokens: 2_000,
      costMicroUsd: 11_111,
      durationMs: 45_000,
      turns: 25,
    });
  });

  it("are in the total of the last days by the instant each run was kept", async () => {
    const app = await applicationThatHoldsInterviews();
    expect((await reportOn(app, TEST_PROJECT, 1)).usage.costMicroUsd).toBe(11_110);
    expect((await reportOn(app, TEST_PROJECT, 2)).usage.costMicroUsd).toBe(11_111);
    const ofOneDay = await summaryOver(app, TEST_PROJECT, 1);
    expect(ofOneDay).toMatchObject({ looks: NO_LOOK, consumed: { sessions: 4 } });
    expect(ofOneDay.consumed.usage.costMicroUsd).toBe(11_110);
    const ofTwoDays = await summaryOver(app, TEST_PROJECT, 2);
    expect(ofTwoDays).toMatchObject({ looks: NO_LOOK, consumed: { sessions: 5 } });
    expect(ofTwoDays.consumed.usage.costMicroUsd).toBe(11_111);
  });

  it("are in the totals of their own project alone", async () => {
    const app = await applicationThatHoldsInterviews();
    expect((await reportOn(app, BLOG)).usage.costMicroUsd).toBe(100_000);
    expect((await summaryOver(app, BLOG, 1)).consumed).toMatchObject({
      usage: { costMicroUsd: 100_000 },
      sessions: 1,
    });
  });

  it("give no word of a command as typed to the report or the summary, which the API sends", async () => {
    const app = await applicationThatHoldsInterviews();
    expect(await interviewIn(app.store, prices)).toMatchObject({
      answer: { commandAsTyped: COMMAND, shown: COMMAND },
      acceptance: { acceptance: { wordsForPoints: [{ words: COMMAND }] } },
    });
    const sent = [await reportOn(app, TEST_PROJECT), await summaryOver(app, TEST_PROJECT, 3)];
    const written = JSON.stringify(sent).toLowerCase();
    expect(WORDS_OF_THE_COMMAND.filter((word) => written.includes(word))).toEqual([]);
  });
});
