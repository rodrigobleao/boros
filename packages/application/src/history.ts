import {
  ABSENT,
  addUsage,
  evolve,
  type Finding,
  NO_USAGE,
  type RunUsage,
  type StreamState,
} from "@boros/kernel";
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

/** Who carried out the last run of a step, as the commit of the step will say: the runtime and its model. */
export function madeBy(history: readonly StoredEvent[], step: number): string | undefined {
  const started = history.findLast((event) => event.body.type === "RunStarted" && event.body.step === step);
  if (started?.body.type !== "RunStarted") return undefined;
  const { runtime, model } = started.body.route;
  return model === undefined ? runtime : `${runtime}/${model}`;
}

/** What the last review that sent the change back found. Nothing when no review did. */
export function lastFindings(history: readonly StoredEvent[]): readonly Finding[] {
  const rejected = history.findLast((event) => event.body.type === "ReviewRejected");
  return rejected?.body.type === "ReviewRejected" ? rejected.body.findings : [];
}
