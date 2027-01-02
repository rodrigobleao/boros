import { ABSENT, evolve, type StreamState } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

const stateByFrozenHistory = new WeakMap<readonly StoredEvent[], StreamState>();

export function freezeWithAllItHolds<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null) return value;
  for (const held of Object.values(value)) freezeWithAllItHolds(held);
  Object.freeze(value);
  return value;
}

export function applyEventsTo(state: StreamState, events: readonly StoredEvent[]): StreamState {
  return events.reduce((before, { body }) => evolve(before, body), state);
}

export function stateKeptWithHistory(history: readonly StoredEvent[]): StreamState | undefined {
  return stateByFrozenHistory.get(history);
}

export function extendHistoryWithItsState(
  history: readonly StoredEvent[],
  added: readonly StoredEvent[],
): readonly StoredEvent[] {
  const stateKept = stateKeptWithHistory(history);
  if (stateKept !== undefined && added.length === 0) return history;
  const whole = [...history, ...added];
  const notAppliedYet = stateKept === undefined ? whole : added;
  for (const event of notAppliedYet) freezeWithAllItHolds(event);
  const state = applyEventsTo(stateKept ?? ABSENT, notAppliedYet);
  stateByFrozenHistory.set(Object.freeze(whole), freezeWithAllItHolds(state));
  return whole;
}
