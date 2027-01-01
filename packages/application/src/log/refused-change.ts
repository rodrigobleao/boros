import {
  ABSENT,
  areBothRoundsAwaited,
  type Continuation,
  evolve,
  type StreamState,
  type UnnoticedChanges,
} from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { stateOf } from "./history.ts";

type BodyOf<Type extends StoredEvent["body"]["type"]> = Extract<StoredEvent["body"], { readonly type: Type }>;
type Refusal = StoredEvent & { readonly body: BodyOf<"GatesFailed"> };

function isRefusal(event: StoredEvent): event is Refusal {
  return event.body.type === "GatesFailed";
}

function isOpeningOfShortMend(
  event: StoredEvent,
): event is StoredEvent & { readonly body: BodyOf<"ShortMendOpened"> } {
  return event.body.type === "ShortMendOpened";
}

export function readLogBeforeLastRefusal(history: readonly StoredEvent[]): readonly StoredEvent[] {
  const refusal = history.findLastIndex(isRefusal);
  return history.slice(0, Math.max(refusal, 0));
}

type WaitingForRemoteOnceSealed = Extract<StreamState, { readonly status: "checking" | "reverifying" }>;

export function isWaitingForRemoteOnceSealed(state: StreamState): state is WaitingForRemoteOnceSealed {
  return state.status === "checking" || (state.status === "reverifying" && state.awaits === "checks");
}

export function isRefusalOfWholeChange({ feedback }: Pick<Continuation, "feedback">): boolean {
  return feedback?.kind === "change_refused" || feedback?.kind === "broken_after_rebase";
}

export type AnsweredShortMend = {
  readonly gate: string;
  readonly lines: Extract<UnnoticedChanges, { readonly kind: "lines" }>["lines"];
};

export function findShortMendAnsweredByRun(
  { feedback }: Pick<Continuation, "feedback">,
  history: readonly StoredEvent[],
): AnsweredShortMend | undefined {
  if (feedback?.kind !== "change_refused" && feedback?.kind !== "broken_after_rebase") return undefined;
  const sinceRefusal = history.slice(history.findLastIndex(isRefusal));
  const opened = sinceRefusal.find(isOpeningOfShortMend);
  return opened && { gate: feedback.gate, lines: opened.body.lines };
}

export function wasLastRefusalAtRemote(history: readonly StoredEvent[]): boolean {
  if (history.findLast(isRefusal)?.body.purpose === "entry") return false;
  return isWaitingForRemoteOnceSealed(stateOf(readLogBeforeLastRefusal(history)));
}

type Doubt = { readonly event: StoredEvent; readonly purpose: BodyOf<"GatesAskedAgain">["purpose"] };

function listDoubtsSettledByPass(
  doubts: readonly Doubt[],
  before: StreamState,
  passed: BodyOf<"GatesPassed">,
): readonly Doubt[] {
  return areBothRoundsAwaited(before) ? doubts.filter(({ purpose }) => purpose === passed.purpose) : doubts;
}

export function refusalsNotRepeated(history: readonly StoredEvent[]): readonly StoredEvent[] {
  const notRepeated = new Set<StoredEvent>();
  let doubted: Doubt[] = [];
  let state: StreamState = ABSENT;
  for (const event of history) {
    const { body } = event;
    if (body.type === "GatesAskedAgain") doubted.push({ event, purpose: body.purpose });
    if (body.type === "GatesFailed") doubted = [];
    if (body.type === "GatesPassed") {
      for (const { event: settled } of listDoubtsSettledByPass(doubted, state, body))
        notRepeated.add(settled);
    }
    state = evolve(state, body);
  }
  return history.filter((event) => notRepeated.has(event));
}
