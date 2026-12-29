import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { usageOf } from "../../log/history.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk, ROOMY_BYTES } from "../../testing/disk.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  COST_OF_ANALYST_MICRO_USD,
  COST_OF_MERGED_MICRO_USD,
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  failFirstRunPastForecast,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../../testing/requests.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED, AnalystAnswerSchema } from "../analyst-answer.ts";

const REASON = "The shop keeps no price to export.";
const END = { answer: "end", why: REASON };
const NO_ROOM_BYTES = 1_000;
const FORECAST = { costMicroUsd: COST_OF_MERGED_MICRO_USD, basis: "all_streams", streams: 1 };
const RUN_THEN_ANALYST = ["run stream-1 step 0 attempt 1", "analyze stream-1"];

async function streamWhoseAnalystAnswers(answers: unknown[], policy = POLICY_WITH_ANALYST) {
  const clock = handClock();
  const disk = new FakeDisk(ROOMY_BYTES);
  const app = testApplication({ policy, clock, disk });
  await mergeStreamThatGivesForecast(app);
  app.world.onAnalyze = () => answers.shift();
  failFirstRunPastForecast(app.world);
  app.world.log.length = 0;
  app.world.opened.length = 0;
  await plan(app, stream, oneStep);
  return { app, clock, disk };
}

async function whatAnalystLeftIn(app: TestApplication) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return bodies.slice(bodies.findIndex(({ type }) => type === "AnalystAsked") + 1);
}

describe("a stream that its analyst ends", () => {
  it("is parked with the reason and keeps its folder, and no run of it starts", async () => {
    const shelved: string[] = [];
    const { app } = await streamWhoseAnalystAnswers([END]);
    app.world.onShelve = (id) => shelved.push(id);
    await runUntilIdle(app);

    expect(app.world.log).toEqual(RUN_THEN_ANALYST);
    expect(app.world.opened).toEqual([`prepare ${stream}`]);
    expect(shelved).toEqual([]);
    const spentMicroUsd = COST_OF_RUN_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST_MICRO_USD;
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "ended_by_analyst",
      detail: REASON,
      at: { status: "ready", spentMicroUsd, forecast: FORECAST },
    });
    expect(await whatAnalystLeftIn(app)).toMatchObject([
      { type: "AnalystSaidEnd", why: REASON, usage: { costMicroUsd: COST_OF_ANALYST_MICRO_USD } },
      { type: "StreamParked", reason: "ended_by_analyst", detail: REASON },
    ]);
    expect(usageOf(await historyOf(app, stream)).costMicroUsd).toBe(spentMicroUsd);
  });

  it("is not taken up by boros, and once its owner takes it up has one run under the limits of any run, and is read by its analyst before the next", async () => {
    const replan = { answer: "replan", why: "The model alone is worth what it costs." };
    const threeAttempts = PolicySchema.parse({ ...POLICY_WITH_ANALYST, maxAttemptsPerStep: 3 });
    const { app, clock } = await streamWhoseAnalystAnswers([END, replan], threeAttempts);
    let isReplanned = false;
    app.world.onReplan = () => {
      isReplanned = true;
      return { steps: [{ title: "Add half of it", instructions: "Create half of it." }], assumptions: [] };
    };
    app.world.onRun = () =>
      isReplanned ? { kind: "succeeded", summary: "done" } : { kind: "failed", why: "it does not build" };
    app.world.usage = { ...app.world.usage, costMicroUsd: COST_OF_RUN_PAST_FORECAST_MICRO_USD };
    await runUntilIdle(app);
    expect(await nextWake(app)).toBeUndefined();
    clock.advance(10 * POLICY_WITH_ANALYST.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(app.world.log).toEqual(RUN_THEN_ANALYST);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "ended_by_analyst" });

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(app.world.log.slice(0, 6)).toEqual([
      ...RUN_THEN_ANALYST,
      "run stream-1 step 0 attempt 2",
      "analyze stream-1",
      "replan stream-1",
      "run stream-1 step 0 attempt 1",
    ]);
    const { runUsd, runMinutes } = threeAttempts.budget;
    const ordered = app.world.requests.filter(({ purpose }) => purpose === "implement").at(2);
    expect(ordered?.limits).toEqual({ costUsd: runUsd, timeoutMs: runMinutes * MS_PER_MINUTE });
    expect(requestsToAnalyst(app.world)[1]?.answer).toEqual(ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("holds a reason that is cut to what the log holds", async () => {
    const { app } = await streamWhoseAnalystAnswers([{ ...END, why: "w".repeat(900) }]);
    await runUntilIdle(app);
    const state = await statusOf(app, stream);
    if (state.status !== "parked") throw new Error(state.status);
    expect(state.reason).toBe("ended_by_analyst");
    expect(state.detail).toBe(`${"w".repeat(494)} [cut]`);
  });

  it("is not ended by an answer with no reason: the analyst is asked again, and told what was wrong", async () => {
    const withoutReason = { answer: "end", why: " " };
    const { app } = await streamWhoseAnalystAnswers([withoutReason, END]);
    await runUntilIdle(app);
    const empty = zodSays(AnalystAnswerSchema, withoutReason, "why");
    const why = `The analyst ended without the answer that was asked. What was wrong: why (${empty}).`;
    expect(await whatAnalystLeftIn(app)).toMatchObject([
      { type: "AnalystFailed", why },
      { type: "AnalystSaidEnd", why: REASON },
      { type: "StreamParked", reason: "ended_by_analyst" },
    ]);
    expect(requestsToAnalyst(app.world)[1]?.brief.opening).toContain(
      `You were asked before, and gave no answer that could be used: ${why}`,
    );
  });
});

describe("two streams of a project, one of which its analyst ends", () => {
  it("leave each other alone: the end changes no event, state or forecast of the other, which goes on to the trunk", async () => {
    const other = StreamIdSchema.parse("other");
    const oneAtATime = PolicySchema.parse({ ...POLICY_WITH_ANALYST, maxConcurrentStreams: 1 });
    const { app, disk } = await streamWhoseAnalystAnswers([], oneAtATime);
    await plan(app, other, twoSteps);
    const readOther = async () => ({
      events: await historyOf(app, other),
      state: await statusOf(app, other),
    });
    const before = await readOther();
    const forecast = { ...FORECAST, costMicroUsd: 2 * COST_OF_MERGED_MICRO_USD };
    expect(before.state).toMatchObject({ status: "ready", forecast });

    app.world.onAnalyze = () => {
      disk.free = NO_ROOM_BYTES;
      return END;
    };
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
    expect(await readOther()).toEqual(before);

    disk.free = ROOMY_BYTES;
    app.world.usage = { ...app.world.usage, costMicroUsd: 1 };
    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    await runUntilIdle(app);
    expect((await statusOf(app, other)).status).toBe("merged");
    expect((await statusOf(app, stream)).status).toBe("parked");
  });
});
