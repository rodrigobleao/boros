import { oneLine, type StoredEvent } from "@boros/application";
import { ABSENT, evolve, type StreamState } from "@boros/kernel";
import { MAX_STATUS_DETAIL_CHARS } from "../constants.ts";
import { withoutTerminalSequences } from "../history/history.ts";
import { costShown, shortened } from "../shared/format.ts";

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
  AnalystSaidGoOnAtLadderEnd: "its analyst gave the step its attempts anew",
  AnalystSaidStopAtLadderEnd: "its analyst stopped the stream for a person",
} as const;

type AnswerOfAnalyst = Extract<StoredEvent["body"], { readonly type: keyof typeof LAST_ANSWER_IN_WORDS }>;

function isAnswerOfAnalyst(body: StoredEvent["body"]): body is AnswerOfAnalyst {
  return Object.hasOwn(LAST_ANSWER_IN_WORDS, body.type);
}

function describeLastAnswerOfAnalyst(state: StreamState, history: readonly StoredEvent[]): string[] {
  const answer = history.map(({ body }) => body).findLast(isAnswerOfAnalyst);
  if (answer === undefined) return [];
  const answered = LAST_ANSWER_IN_WORDS[answer.type];
  const isReasonOfPark = state.status === "parked" && state.detail === answer.why;
  if (isReasonOfPark) return [answered];
  const why = withoutTerminalSequences(oneLine(answer.why));
  return [`${answered}: ${shortened(why, MAX_STATUS_DETAIL_CHARS)}`];
}

export function describeForecastAndLastAnswer(state: StreamState, history: readonly StoredEvent[]): string {
  return [...describeSpendingBesideForecast(history), ...describeLastAnswerOfAnalyst(state, history)].join(
    ", ",
  );
}
