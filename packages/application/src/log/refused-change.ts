import type { Continuation, StreamState } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { stateOf } from "./history.ts";

export function readLogBeforeLastRefusal(history: readonly StoredEvent[]): readonly StoredEvent[] {
  const refusal = history.findLastIndex(({ body }) => body.type === "GatesFailed");
  return history.slice(0, Math.max(refusal, 0));
}

type WaitingForRemoteOnceSealed = Extract<StreamState, { readonly status: "checking" | "reverifying" }>;

export function isWaitingForRemoteOnceSealed(state: StreamState): state is WaitingForRemoteOnceSealed {
  return state.status === "checking" || (state.status === "reverifying" && state.awaits === "checks");
}

export function isRefusalOfWholeChange({ feedback }: Pick<Continuation, "feedback">): boolean {
  return feedback?.kind === "change_refused" || feedback?.kind === "broken_after_rebase";
}

export function wasLastRefusalAtRemote(history: readonly StoredEvent[]): boolean {
  return isWaitingForRemoteOnceSealed(stateOf(readLogBeforeLastRefusal(history)));
}
