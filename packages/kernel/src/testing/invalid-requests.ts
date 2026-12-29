import type { Policy } from "../policy/policy.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { atSecondStep, DIAGNOSER_ROUTE, LADDER_ENDS, LADDER_LIMITS, policyOfLadder } from "./ladder-end.ts";
import { analyzingAtSecondStep, policyWithForecastOfOneDollar } from "./past-forecast.ts";
import { gaveUp, planned, reviewing, type SessionReport, start, told } from "./telling.ts";

export const WITH_DIAGNOSIS = policyOfLadder({}, { diagnose: DIAGNOSER_ROUTE });
export const WITH_NEW_PLAN = policyOfLadder({ replan: { times: 1 } });
export const PAST_FORECAST = policyWithForecastOfOneDollar();

export function openedWithIntentAlone(limits: Policy): StreamState {
  return told(limits, ABSENT, { type: "OpenStream", intent: "Sell books." }).after;
}

export type SessionAtWork = {
  readonly session: string;
  readonly work: string;
  readonly limits: Policy;
  readonly atWork: StreamState;
  readonly report: SessionReport;
};

export const SESSIONS_AT_WORK: readonly SessionAtWork[] = [
  {
    session: "a planning",
    work: "planning",
    limits: LADDER_LIMITS,
    atWork: told(LADDER_LIMITS, openedWithIntentAlone(LADDER_LIMITS), start).after,
    report: "ReportPlan",
  },
  {
    session: "a run",
    work: "run",
    limits: LADDER_LIMITS,
    atWork: told(LADDER_LIMITS, atSecondStep(LADDER_LIMITS), start, gaveUp, start).after,
    report: "ReportRun",
  },
  {
    session: "a diagnosis",
    work: "diagnosis",
    limits: WITH_DIAGNOSIS,
    atWork: told(WITH_DIAGNOSIS, planned(WITH_DIAGNOSIS), start, gaveUp, start, gaveUp).after,
    report: "ReportDiagnosis",
  },
  {
    session: "a new plan of what is left",
    work: "replanning",
    limits: WITH_NEW_PLAN,
    atWork: told(WITH_NEW_PLAN, planned(WITH_NEW_PLAN), start, gaveUp, start, gaveUp).after,
    report: "ReportPlan",
  },
  {
    session: "an analyst past the forecast",
    work: "analysis",
    limits: PAST_FORECAST,
    atWork: analyzingAtSecondStep(PAST_FORECAST),
    report: "ReportAnalysis",
  },
  {
    session: "an analyst at the end of the ladder",
    work: "analysis",
    limits: LADDER_LIMITS,
    atWork: LADDER_ENDS.running.asked,
    report: "ReportAnalysis",
  },
  {
    session: "a review",
    work: "review",
    limits: LADDER_LIMITS,
    atWork: reviewing(LADDER_LIMITS),
    report: "ReportReview",
  },
];
