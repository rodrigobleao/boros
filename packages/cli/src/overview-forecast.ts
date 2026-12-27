import { oneLine, type StoredEvent } from "@boros/application";
import { ABSENT, evolve, type StreamState } from "@boros/kernel";
import { MAX_STATUS_DETAIL_CHARS } from "./constants.ts";
import { costShown, shortened } from "./format.ts";
import { withoutTerminalSequences } from "./history.ts";

type StreamWithPlan = Extract<StreamState, { readonly plan: unknown }>;

function lastStateWithPlan(history: readonly StoredEvent[]): StreamWithPlan | undefined {
  let state = ABSENT;
  let withPlan: StreamWithPlan | undefined;
  for (const { body } of history) {
    state = evolve(state, body);
    if ("plan" in state) withPlan = state;
  }
  return withPlan;
}

function describeSpendingBesideForecast(history: readonly StoredEvent[]): string[] {
  const planned = lastStateWithPlan(history);
  if (planned?.forecast === undefined) return [];
  return [
    `${costShown(planned.spentMicroUsd)} spent`,
    `forecast ${costShown(planned.forecast.costMicroUsd)}`,
  ];
}

const LAST_ANSWER_IN_WORDS = {
  AnalystSaidGoOn: "its analyst went on",
  AnalystSaidReplan: "its analyst had the rest planned again",
  AnalystSaidEnd: "its analyst ended the stream",
} as const;

function describeLastAnswerOfAnalyst(state: StreamState, history: readonly StoredEvent[]): string[] {
  const answer = history
    .map(({ body }) => body)
    .findLast(
      (body) =>
        body.type === "AnalystSaidGoOn" ||
        body.type === "AnalystSaidReplan" ||
        body.type === "AnalystSaidEnd",
    );
  if (answer === undefined) return [];
  const answered = LAST_ANSWER_IN_WORDS[answer.type];
  const isReasonOfPark = state.status === "parked" && state.reason === "ended_by_analyst";
  if (isReasonOfPark) return [answered];
  const why = withoutTerminalSequences(oneLine(answer.why));
  return [`${answered}: ${shortened(why, MAX_STATUS_DETAIL_CHARS)}`];
}

export function describeForecastAndLastAnswer(state: StreamState, history: readonly StoredEvent[]): string {
  return [...describeSpendingBesideForecast(history), ...describeLastAnswerOfAnalyst(state, history)].join(
    ", ",
  );
}
