import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { sessionsInPlace, sessionsOf, usageOf } from "../../log/history.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { type FakeWorld, testApplication } from "../../testing/fakes.ts";
import {
  ANALYST_ROUTE,
  COST_OF_ANALYST_MICRO_USD,
  COST_OF_MERGED_MICRO_USD,
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
  sealStepsPastForecast,
} from "../../testing/past-forecast.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps, until } from "../../testing/requests.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { ANALYST_JSON_SCHEMA, AnalystAnswerSchema } from "../analyst-answer.ts";

const GO_ON = { answer: "go_on", forecastUsd: 5, why: "Only the tests are left." };
const PLENTY_OF_ROOM_BYTES = 900_000_000_000;
const NO_ROOM_BYTES = 1_000;

async function plannedPastForecast(
  onAnalyze: FakeWorld["onAnalyze"] = () => GO_ON,
  policy = POLICY_WITH_ANALYST,
) {
  const clock = handClock();
  const disk = new FakeDisk(PLENTY_OF_ROOM_BYTES);
  const app = testApplication({ policy, clock, disk });
  await mergeStreamThatGivesForecast(app);
  app.world.onAnalyze = onAnalyze;
  sealStepsPastForecast(app.world);
  app.world.log.length = 0;
  await plan(app, stream, twoSteps);
  return { app, clock, disk };
}

async function bodiesOf(app: ReturnType<typeof testApplication>, id = stream) {
  return (await historyOf(app, id)).map(({ body }) => body);
}

async function refusalsOfAnalystIn(app: ReturnType<typeof testApplication>) {
  return (await bodiesOf(app)).flatMap((body) => (body.type === "AnalystFailed" ? [body.why] : []));
}

describe("a stream that passed its forecast", () => {
  it("is read by an analyst before its next run, which goes on under the new forecast", async () => {
    const { app } = await plannedPastForecast();
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "analyze stream-1",
      "run stream-1 step 1 attempt 1",
      "gates stream-1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body).filter(({ type }) => type.startsWith("Analyst"))).toMatchObject([
      {
        type: "AnalystAsked",
        spentMicroUsd: COST_OF_RUN_PAST_FORECAST_MICRO_USD,
        forecast: { costMicroUsd: 2 * COST_OF_MERGED_MICRO_USD, basis: "all_streams", streams: 1 },
        route: ANALYST_ROUTE,
      },
      {
        type: "AnalystSaidGoOn",
        forecast: { costMicroUsd: 5_000_000, basis: "analyst", streams: 0 },
        why: "Only the tests are left.",
        usage: { costMicroUsd: COST_OF_ANALYST_MICRO_USD },
      },
    ]);
    expect(sessionsOf(history)).toBe(3);
    expect(sessionsInPlace(history)).toBe(0);
    expect(usageOf(history).costMicroUsd).toBe(
      2 * COST_OF_RUN_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST_MICRO_USD,
    );
  });

  it("asks for a session that reads the folder of the last run and writes nothing", async () => {
    const { app } = await plannedPastForecast();
    await runUntilIdle(app);
    const [request] = requestsToAnalyst(app.world);
    const lastRun = app.world.requests.find(({ workspace }) => workspace.stream === stream);
    expect(request).toMatchObject({
      purpose: "analyze",
      access: "read",
      route: ANALYST_ROUTE,
      step: 1,
      attempt: 1,
      instructions: "Expose the books.",
      workspace: lastRun?.workspace,
      limits: lastRun?.limits,
      isolation: lastRun?.isolation,
      environment: lastRun?.environment,
      answer: ANALYST_JSON_SCHEMA,
    });
    expect(request?.session).toBeUndefined();
    expect(request?.brief.opening).toContain("The work has spent $0.03. Its forecast was $0.02.");
    expect(request?.brief.opening).toContain("- Step 1: Add the model");
    const runs = app.world.requests.filter(
      ({ purpose, workspace }) => purpose === "implement" && workspace.stream === stream,
    );
    expect(app.world.opened.filter((line) => line.endsWith(` ${stream}`))).toHaveLength(runs.length);
  });

  it.each([
    ["has no forecast", { answer: "go_on", why: "It is nearly done." }, "forecastUsd"],
    ["has a reason of spaces alone", { ...GO_ON, why: " \n" }, "why"],
  ])("is told what was wrong with a go on that %s, and asked again", async (_what, unreadable, field) => {
    const answers: unknown[] = [unreadable, GO_ON];
    const { app } = await plannedPastForecast(() => answers.shift());
    await runUntilIdle(app);
    const missing = zodSays(AnalystAnswerSchema, unreadable, field);
    const why = `The analyst ended without the answer that was asked. What was wrong: ${field} (${missing}).`;
    expect(await refusalsOfAnalystIn(app)).toEqual([why]);
    const [first, second] = requestsToAnalyst(app.world).map(({ brief }) => brief.opening);
    expect(first).not.toContain("You were asked before");
    expect(second).toContain(`You were asked before, and gave no answer that could be used: ${why}`);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is parked once its analyst failed as often as a step may, and boros takes it up by itself", async () => {
    let asked = 0;
    const { app, clock } = await plannedPastForecast(() =>
      ++asked <= 2 ? { kind: "failed", why: `it crashed ${"x".repeat(600)}` } : GO_ON,
    );
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const refusals = await refusalsOfAnalystIn(app);
    expect(refusals.map((why) => [why.slice(0, 10), why.length])).toEqual([
      ["it crashed", 500],
      ["it crashed", 500],
    ]);

    clock.advance(POLICY_WITH_ANALYST.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(asked).toBe(3);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("waits for the runtime of its analyst until the instant that it gave, and then for room on the disk", async () => {
    const answers: unknown[] = [];
    const { app, clock, disk } = await plannedPastForecast(() => answers.shift());
    const until = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    answers.push({ kind: "postponed", why: "out of quota", until }, GO_ON);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "analyzing",
      hold: { runtime: "fake", until, why: "out of quota" },
    });
    expect(await nextWake(app)).toBe(until);
    expect(answers).toEqual([GO_ON]);

    clock.advance(30 * MS_PER_MINUTE);
    disk.free = NO_ROOM_BYTES;
    await runUntilIdle(app);
    expect(answers).toEqual([GO_ON]);

    disk.free = PLENTY_OF_ROOM_BYTES;
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

async function costTakenFromAnswer(forecastUsd: number): Promise<number | undefined> {
  const { app } = await plannedPastForecast(() => ({ ...GO_ON, forecastUsd }));
  await runUntilIdle(app);
  const [said, ...others] = (await bodiesOf(app)).flatMap((body) =>
    body.type === "AnalystSaidGoOn" ? [body.forecast] : [],
  );
  expect(others).toEqual([]);
  expect(said).toMatchObject({ basis: "analyst", streams: 0 });
  return said?.costMicroUsd;
}

describe("the forecast that an analyst answers", () => {
  it("is taken to the millionth of a dollar", async () => {
    expect(await costTakenFromAnswer(12.345_678_4)).toBe(12_345_678);
  });

  it("takes a forecast larger than the log can hold as the largest that it holds", async () => {
    expect(await costTakenFromAnswer(1e30)).toBe(2 ** 53 - 1);
  });

  it("comes with a reason that is cut to what the log holds", async () => {
    const { app } = await plannedPastForecast(() => ({ ...GO_ON, why: "w".repeat(900) }));
    await runUntilIdle(app);
    const [why] = (await bodiesOf(app)).flatMap((body) =>
      body.type === "AnalystSaidGoOn" ? [body.why] : [],
    );
    expect(why).toHaveLength(500);
  });
});

describe("an analyst at work", () => {
  const atWork = () => new Promise<never>(() => {});

  it("is stopped when its stream is cancelled, and what it cost is counted", async () => {
    const { app } = await plannedPastForecast(atWork);
    const working = runUntilIdle(app);
    await until(() => requestsToAnalyst(app.world).length === 1);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    await working;
    expect(app.world.stopped).toEqual([{ kind: "run", ref: requestsToAnalyst(app.world)[0]?.run }]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      at: {
        status: "analyzing",
        spentMicroUsd: COST_OF_RUN_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST_MICRO_USD,
      },
    });
  });

  it("is left alone by a boros that starts, since its stream waits for it", async () => {
    const { app } = await plannedPastForecast(atWork);
    void runUntilIdle(app);
    await until(() => requestsToAnalyst(app.world).length === 1);
    expect(await stopStrays(testApplication({ store: app.store, world: app.world }))).toBe(0);
    expect(await app.world.list()).toHaveLength(1);
  });
});

describe("two streams of a project, one of which passed its forecast", () => {
  it("leave each other alone: no answer of its analyst changes an event, the state or the forecast of the other", async () => {
    const other = StreamIdSchema.parse("other");
    const oneAtATime = PolicySchema.parse({ ...POLICY_WITH_ANALYST, maxConcurrentStreams: 1 });
    const answers: unknown[] = [{ opinion: "It is hard." }, GO_ON];
    const { app } = await plannedPastForecast(() => answers.shift() ?? GO_ON, oneAtATime);
    await plan(app, other, twoSteps);
    const readOther = async () => ({
      events: await historyOf(app, other),
      state: await statusOf(app, other),
    });
    const before = await readOther();
    expect(before.state).toMatchObject({
      status: "ready",
      forecast: { costMicroUsd: 2 * COST_OF_MERGED_MICRO_USD, basis: "all_streams", streams: 1 },
    });
    const run = app.world.onRun;
    const seenAfterAnswers: unknown[] = [];
    app.world.onRun = async (request) => {
      if (request.workspace.stream === stream && request.step === 1) {
        seenAfterAnswers.push(await readOther());
      }
      return run(request);
    };
    await runUntilIdle(app);
    expect(answers).toEqual([]);
    expect(seenAfterAnswers).toEqual([before]);
    expect((await bodiesOf(app)).filter(({ type }) => type.startsWith("Analyst"))).toHaveLength(3);
  });
});
