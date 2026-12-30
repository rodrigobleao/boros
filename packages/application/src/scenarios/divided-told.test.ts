import { InstantSchema, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { evidenceOf } from "../improve/evidence.ts";
import { reportOf } from "../reports/report.ts";
import { summaryOf, WorkSummarySchema } from "../reports/summary.ts";
import { streamsOf } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { type HandClock, handClock } from "../testing/clocks.ts";
import {
  answerPlanning,
  ask,
  carryingAtMost,
  firstPart,
  secondPart,
  shop,
  thirdPart,
  threeSteps,
  workUntilFirstPartRuns,
} from "../testing/divided.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { openOwn } from "../testing/own.ts";
import { oneStep, plan, statusOf, tell } from "../testing/requests.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const BEGINNING = at(0);
const DIVIDED_AT = at(5_000);
const FAR_AWAY = at(1_000_000);
const ONE_ATTEMPT = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
const DIVISION_OF_SHOP = {
  stream: "shop",
  intent: "Sell books in the shop. Refs #7.",
  parts: ["shop-1", "shop-2", "shop-3"],
  at: 5_000,
};
const TAKEN_FOR_GRANTED_OF_SHOP = {
  stream: "shop",
  intent: "Sell books in the shop. Refs #7.",
  assumptions: ["Prices are in cents."],
  at: 5_000,
};

function dividingApplication(clock: HandClock = handClock(DIVIDED_AT), policy = TEST_POLICY) {
  return testApplication({ clock, policy: carryingAtMost(1, policy) });
}

async function historiesIn(app: TestApplication) {
  return (await streamsOf(app, TEST_PROJECT)).map(({ history }) => history);
}

async function summarize(app: TestApplication, since = BEGINNING, until = FAR_AWAY) {
  return summaryOf(await historiesIn(app), since, until);
}

function failSecondPart(app: TestApplication): void {
  app.world.onRun = ({ instructions }) =>
    instructions === "Expose the books."
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "done" };
}

describe("the summary of a request that was divided", () => {
  it("lists it once with its intent, its parts in order and when, while the parts are under way and once they merged", async () => {
    const app = dividingApplication();
    const { finish } = await workUntilFirstPartRuns(app);
    const underWay = await summarize(app);
    expect(underWay.divided).toEqual([DIVISION_OF_SHOP]);
    expect(underWay).toMatchObject({ merged: [], stopped: [], aboveAutonomy: [] });

    await finish();
    const merged = await summarize(app);
    expect(merged.divided).toEqual([DIVISION_OF_SHOP]);
    expect(merged.merged.map(({ stream }) => stream)).toEqual([firstPart, secondPart, thirdPart]);
    expect(merged).toMatchObject({ stopped: [], aboveAutonomy: [] });
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
  });

  it("lists it only in the window that it was divided in, both ends included", async () => {
    const app = dividingApplication();
    await ask(app, shop, { steps: threeSteps });
    expect((await summarize(app, DIVIDED_AT, DIVIDED_AT)).divided).toEqual([DIVISION_OF_SHOP]);
    expect((await summarize(app, at(DIVIDED_AT + 1))).divided).toEqual([]);
    expect((await summarize(app, BEGINNING, at(DIVIDED_AT - 1))).divided).toEqual([]);
  });

  it("lists the divided streams in the order they were divided, and no stream that was carried whole", async () => {
    const clock = handClock(DIVIDED_AT);
    const app = dividingApplication(clock);
    await ask(app, StreamIdSchema.parse("whole"), { steps: oneStep });
    await ask(app, shop, { steps: threeSteps });
    clock.advance(10);
    await ask(app, StreamIdSchema.parse("maps"), { steps: threeSteps });
    const latestFirst = (await historiesIn(app)).reverse();
    expect(summaryOf(latestFirst, BEGINNING, FAR_AWAY).divided.map(({ stream }) => stream)).toEqual([
      "shop",
      "maps",
    ]);
  });

  it("does not have it among the ones that stopped, also when it stopped before it was divided", async () => {
    const app = dividingApplication();
    app.world.onPlan = () => ({ steps: [] });
    await ask(app, shop);
    await runUntilIdle(app);
    expect((await summarize(app)).stopped.map(({ stream }) => stream)).toEqual([shop]);

    answerPlanning(app);
    expect((await tell(app, shop, { type: "ResumeStream" })).kind).toBe("accepted");
    await runUntilIdle(app);
    expect((await statusOf(app, shop)).status).toBe("divided");
    const summary = await summarize(app);
    expect(summary.stopped).toEqual([]);
    expect(summary.divided.map(({ stream }) => stream)).toEqual([shop]);
  });

  it("is read with an empty list when it was written before the list existed", () => {
    const empty = summaryOf([], BEGINNING, FAR_AWAY);
    const { divided, ...older } = empty;
    expect(divided).toEqual([]);
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(older)))).toEqual(empty);
  });

  it("tells what the planner took for granted once, under the original and under none of its parts", async () => {
    const app = dividingApplication();
    const { finish } = await workUntilFirstPartRuns(app);
    expect((await summarize(app)).assumptions).toEqual([TAKEN_FOR_GRANTED_OF_SHOP]);
    await finish();
    expect((await summarize(app)).assumptions).toEqual([TAKEN_FOR_GRANTED_OF_SHOP]);
  });

  it("tells under a part what the planner that planned that part again took for granted", async () => {
    const app = dividingApplication(handClock(DIVIDED_AT), ONE_ATTEMPT);
    answerPlanning(app);
    failSecondPart(app);
    app.world.onReplan = () => ({ steps: oneStep, assumptions: ["The books have pages."] });
    await ask(app, shop);
    await runUntilIdle(app);
    expect((await summarize(app)).assumptions).toEqual([
      TAKEN_FOR_GRANTED_OF_SHOP,
      { ...TAKEN_FOR_GRANTED_OF_SHOP, stream: "shop-2", assumptions: ["The books have pages."] },
    ]);
  });

  it("lists a request of boros itself once among what it asked for, as divided, and none of its parts", async () => {
    const app = dividingApplication();
    answerPlanning(app);
    const own: StreamId = StreamIdSchema.parse("improve-one");
    await openOwn(app, own, ["gate: tests refused work"], "Mend the gate.");
    await runUntilIdle(app);
    const summary = await summarize(app);
    expect(summary.merged.map(({ stream }) => stream)).toEqual([
      "improve-one-1",
      "improve-one-2",
      "improve-one-3",
    ]);
    expect(summary.proposed).toEqual([
      {
        stream: "improve-one",
        intent: "Mend the gate.",
        evidence: ["gate: tests refused work"],
        status: "divided",
        at: 5_000,
      },
    ]);
  });
});

describe("the report of a request that was divided", () => {
  it("counts it in a number of its own, neither among the open nor among the parked", async () => {
    const app = dividingApplication();
    const { finish } = await workUntilFirstPartRuns(app);
    const underWay = reportOf(await historiesIn(app));
    expect(underWay).toMatchObject({ streams: 4, merged: 0, open: 3, divided: 1 });
    expect(underWay.parked).toEqual({});

    await finish();
    const merged = reportOf(await historiesIn(app));
    expect(merged).toMatchObject({ streams: 4, merged: 3, open: 0, divided: 1 });
    expect(merged.parked).toEqual({});
  });

  it("counts none when every stream was carried whole", async () => {
    const app = dividingApplication();
    await plan(app, shop, oneStep);
    expect(reportOf(await historiesIn(app))).toMatchObject({ streams: 1, open: 1, divided: 0 });
  });
});

describe("what boros measures of its own work, when a request was divided", () => {
  const factsIn = async (app: TestApplication) =>
    evidenceOf(TEST_PROJECT.id, await historiesIn(app), FAR_AWAY).facts;
  const assumedIn = (facts: readonly string[]) => facts.filter((fact) => fact.startsWith("assumed: "));

  it("does not call the divided stream open, and says where it is by its own word", async () => {
    const app = dividingApplication();
    answerPlanning(app);
    await openOwn(app, StreamIdSchema.parse("improve-one"), ["a fact"]);
    await runUntilIdle(app);
    const facts = await factsIn(app);
    expect(facts).toContain("numbers: streams » 4 streams, 3 in the trunk, 0 under way");
    expect(facts).toContain("own: improve-one » boros asked for it by itself, and it is divided");
    expect(assumedIn(facts)).toEqual([]);
  });

  it("tells once, of the original, what its planner took for granted when a part of it went wrong", async () => {
    const app = dividingApplication(handClock(DIVIDED_AT), ONE_ATTEMPT);
    answerPlanning(app);
    failSecondPart(app);
    app.world.onReplan = () => ({});
    await ask(app, shop);
    await ask(app, StreamIdSchema.parse("maps"));
    await runUntilIdle(app);
    app.world.onRun = () => ({ kind: "failed", why: "it does not build" });
    await plan(app, StreamIdSchema.parse("alone"), oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, secondPart)).status).toBe("parked");
    expect((await statusOf(app, StreamIdSchema.parse("alone"))).status).toBe("parked");
    expect(assumedIn(await factsIn(app))).toEqual([
      "assumed: maps: Prices are in cents. » its planner took this for granted",
      "assumed: shop: Prices are in cents. » its planner took this for granted",
    ]);
  });
});
