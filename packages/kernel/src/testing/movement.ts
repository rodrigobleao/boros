import type { StreamState } from "../state/state.ts";
import { costingMicroUsd, policyWithForecastOfOneDollar } from "./past-forecast.ts";
import {
  changed,
  ONE_STEP,
  passed,
  planned,
  ran,
  rejected,
  saidGoOn,
  sealed,
  start,
  told,
} from "./telling.ts";

export const LIMITS_WITH_REVIEW = policyWithForecastOfOneDollar({
  maxAttemptsPerStep: 3,
  review: { fromTier: "T0", maxRounds: 4 },
});

export const WHY_NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";

export const FIRST_STEP = { step: 0, title: "Add the file" };

export const problemIn = (path: string) => ({ path, problem: `What is wrong in ${path}.` });

export const foundIn = (...paths: string[]) => ({
  ...rejected,
  outcome: {
    kind: "rejected",
    findings: paths.map((path) => ({ ...problemIn(path), evidence: "Its test shows it." })),
  },
});

export const COST_PAST_ANY_FORECAST_MICRO_USD = 2_100_000;
export const toReview = [start, ran, passed, sealed, changed()];
export const costlyToReview = [
  start,
  costingMicroUsd(ran, COST_PAST_ANY_FORECAST_MICRO_USD),
  passed,
  sealed,
  changed(),
];

function readProgress(state: StreamState) {
  if (!("movement" in state)) throw new Error(`A stream that is ${state.status} holds nothing that moved.`);
  return state;
}

export function movedIn(state: StreamState) {
  return readProgress(state).movement.moved;
}

export function goOnFrom(asked: StreamState): StreamState {
  const goOn = saidGoOn(readProgress(asked).spentMicroUsd + 100_000);
  const { after } = told(LIMITS_WITH_REVIEW, asked, goOn);
  if (after.status !== "ready") throw new Error(`The go on left the stream ${after.status}.`);
  return after;
}

export const oneStep = () => planned(LIMITS_WITH_REVIEW, ONE_STEP);

export function goneOnAfterReviewFound(...paths: string[]): StreamState {
  return goOnFrom(told(LIMITS_WITH_REVIEW, oneStep(), ...costlyToReview, foundIn(...paths), start).after);
}
