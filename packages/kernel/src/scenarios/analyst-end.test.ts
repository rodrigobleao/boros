import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import type { PolicyAndMergedStreams } from "../policy/forecast.ts";
import { isOpen } from "../scheduling/open.ts";
import { revisitAt } from "../scheduling/revisit.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import {
  ANALYST_ROUTE,
  analyzing,
  costingMicroUsd,
  FORECAST_OF_ONE_STEP,
  policyWithForecastOfOneDollar,
  readyAfterSpending,
  SPENT_PAST_FORECAST_MICRO_USD,
} from "../testing/past-forecast.ts";
import {
  addressed,
  cancel,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  planned,
  ran,
  resume,
  saidEnd,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, instantAt, usageAt } from "../testing/walk.ts";

const LIMITS = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 3 });
const REASON = "What is left costs more than it is worth.";
const SPENT_WITH_ANALYST = SPENT_PAST_FORECAST_MICRO_USD + usageAt(1).costMicroUsd;
const SAID_END = { type: "AnalystSaidEnd", why: REASON, usage: usageAt(1) };
const PARKED_FOR_IT = { type: "StreamParked", reason: "ended_by_analyst", detail: REASON };

function readyWithRunPutOff(limits: PolicyAndMergedStreams): StreamState {
  const outcome = { kind: "postponed", until: instantAt(90), why: "no quota" };
  const putOff = costingMicroUsd({ ...gaveUp, outcome, session: "kept" }, SPENT_PAST_FORECAST_MICRO_USD);
  return told(limits, planned(limits, ONE_STEP), start, putOff).after;
}

describe("an analyst that ends its stream", () => {
  it("parks the stream with its sentence, counts what the session consumed and starts no run", () => {
    const turn = told(LIMITS, analyzing(LIMITS), saidEnd);
    expect(turn.events).toEqual([SAID_END, PARKED_FOR_IT]);
    expect(turn.after).toMatchObject({
      status: "parked",
      reason: "ended_by_analyst",
      detail: REASON,
      at: { status: "ready", spentMicroUsd: SPENT_WITH_ANALYST, forecast: FORECAST_OF_ONE_STEP },
    });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
    expect(told(LIMITS, turn.after, start).events).toEqual([]);
  });

  it("leaves it for its owner: it is not open, and boros never takes it up by itself", () => {
    const { after } = told(LIMITS, analyzing(LIMITS), saidEnd);
    expect(isOpen(after)).toBe(false);
    const stopped = { reason: "ended_by_analyst", at: instantAt(1), revisits: 0 } as const;
    expect(revisitAt(stopped, LIMITS)).toBeUndefined();
  });

  it.each([
    ["taken up by its owner", [resume]],
    ["cancelled once it was parked, and then taken up", [cancel, resume]],
  ])("has one run start, and is asked again only after it, when the stream is %s", (_what, words) => {
    const takenUp = told(LIMITS, analyzing(LIMITS), saidEnd, ...words);
    expect(takenUp.events).toEqual([{ type: "StreamResumed", orderedToGoOn: true }]);
    expect(takenUp.after).toEqual({
      ...readyAfterSpending(LIMITS, SPENT_PAST_FORECAST_MICRO_USD),
      spentMicroUsd: SPENT_WITH_ANALYST,
      orderToGoOn: "stands",
      ask: askOf(analyzing(LIMITS)),
    });
    const started = told(LIMITS, takenUp.after, start);
    expect(started.events).toEqual([
      { type: "RunStarted", step: 0, attempt: 2, route: { runtime: "scripted" } },
    ]);
    const asked = told(LIMITS, started.after, gaveUp, start);
    expect(asked.events).toEqual([
      {
        type: "AnalystAsked",
        spentMicroUsd: SPENT_WITH_ANALYST,
        forecast: FORECAST_OF_ONE_STEP,
        route: ANALYST_ROUTE,
      },
    ]);
    expect(effectsOfTurn(asked)).toMatchObject([
      { kind: "AnalyzeSpending", spentMicroUsd: SPENT_WITH_ANALYST },
    ]);
  });

  it("gives the stream back the hold and the session that its run had before the analyst was asked", () => {
    const ready = readyWithRunPutOff(LIMITS);
    expect(ready).toMatchObject({ status: "ready", hold: { until: instantAt(90) }, session: "kept" });
    const asked = told(LIMITS, ready, start).after;
    const takenUp = told(LIMITS, asked, saidEnd, resume).after;
    expect(takenUp).toEqual({
      ...ready,
      spentMicroUsd: SPENT_WITH_ANALYST,
      orderToGoOn: "stands",
      ask: askOf(asked),
    });
  });
});

describe("an end told to a stream that waits for something else", () => {
  const running = told(LIMITS, readyAfterSpending(LIMITS, 0), start).after;
  const asked = analyzing(LIMITS);
  const ended = told(LIMITS, asked, saidEnd).after;

  it.each([
    ["for its run", running, addressed(running, saidEnd)],
    ["for its gates", told(LIMITS, running, ran).after, addressed(told(LIMITS, running, ran).after, saidEnd)],
    ["for its start", readyAfterSpending(LIMITS, 0), addressed(asked, saidEnd)],
    ["for its owner, as the same end told twice does", ended, addressed(asked, saidEnd)],
  ])("is refused as a report that came too late: %s", (_what, state, end) => {
    expect(decide(state, end, LIMITS)).toEqual({
      ok: false,
      refusal: { reason: "stale_report", status: state.status },
    });
  });

  it("cannot be put by a log where no analyst was asked", () => {
    const event: StreamEvent = { type: "AnalystSaidEnd", why: REASON, usage: usageAt(1) };
    expect(evolve(running, event)).toEqual({
      status: "inconsistent",
      event: "AnalystSaidEnd",
      previous: "running",
    });
  });
});

describe("the reason of an end", () => {
  const isReportRead = (why: unknown) =>
    StreamCommandSchema.safeParse({ ...saidEnd, ask: 1, outcome: { kind: "end", why } }).success;
  const isEventRead = (why: unknown) => StreamEventSchema.safeParse({ ...SAID_END, why }).success;

  it.each([
    { of: "the report", isRead: isReportRead },
    { of: "the event", isRead: isEventRead },
  ])("is never left out of $of, nor empty, and has at most the length of a summary", ({ isRead }) => {
    expect([undefined, "", "x".repeat(MAX_SUMMARY_CHARS + 1)].filter(isRead)).toEqual([]);
    const taken = ["x", "x".repeat(MAX_SUMMARY_CHARS)];
    expect(taken.filter(isRead)).toEqual(taken);
  });
});
