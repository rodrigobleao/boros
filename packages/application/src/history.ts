import { ABSENT, evolve, type StreamState } from "@boros/kernel";
import type { Origin, StoredEvent } from "./ports.ts";

/** The state of a stream is its events applied in order. */
export function stateOf(history: readonly StoredEvent[]): StreamState {
  return history.reduce((state, event) => evolve(state, event.body), ABSENT);
}

/** Where a stream belongs: the organization and the project of its first event. */
export function originOf(history: readonly StoredEvent[]): Origin | undefined {
  const first = history[0];
  return first ? { organization: first.meta.organization, project: first.meta.project } : undefined;
}
