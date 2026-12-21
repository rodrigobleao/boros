import { ABSENT, addUsage, evolve, NO_USAGE, type RunUsage, type StreamState } from "@boros/kernel";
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

/** What the runs of a stream consumed, all of them: the ones that failed or were put off count too. */
export function usageOf(history: readonly StoredEvent[]): RunUsage {
  return history.reduce(
    (total, { body }) => ("usage" in body ? addUsage(total, body.usage) : total),
    NO_USAGE,
  );
}

/** How many runs a stream started. */
export function runsOf(history: readonly StoredEvent[]): number {
  return history.filter((event) => event.body.type === "RunStarted").length;
}
