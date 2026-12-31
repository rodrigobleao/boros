import type { PurposeReachingRemote } from "../plan/plan.ts";
import type { EffectId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";

export const TIME_TO_LIST_JOBS_OF_ROUND_MS = 3 * MS_PER_MINUTE;

type AskedRound = { readonly round: EffectId; readonly isStreamUrgent: boolean };

export type EntryRound = AskedRound & { readonly purpose: "integration" };

export type RoundInLine = AskedRound & { readonly purpose: Exclude<PurposeReachingRemote, "integration"> };

export type RoundToSend = EntryRound | RoundInLine;

export type OrderOfRounds = {
  readonly atOnce: readonly EntryRound[];
  readonly line: readonly RoundInLine[];
};

export type JobsOfSentRound =
  | { readonly kind: "job_waits" }
  | { readonly kind: "not_listed"; readonly sentAt: Instant }
  | { readonly kind: "no_job_waits" }
  | { readonly kind: "forge_could_not_say" };

export type NextOfLine =
  | { readonly kind: "line_empty" }
  | { readonly kind: "held_by_waiting_job" }
  | { readonly kind: "held_by_jobs_not_listed" }
  | { readonly kind: "send"; readonly round: RoundInLine };

export type RoundsToSendNow = {
  readonly atOnce: readonly EntryRound[];
  readonly next: NextOfLine;
};

export function orderRoundsToSend(roundsAsAsked: readonly RoundToSend[]): OrderOfRounds {
  const atOnce = roundsAsAsked.filter((asked) => asked.purpose === "integration");
  const mayWait = roundsAsAsked.filter((asked) => asked.purpose !== "integration");
  const urgent = mayWait.filter(({ isStreamUrgent }) => isStreamUrgent);
  const others = mayWait.filter(({ isStreamUrgent }) => !isStreamUrgent);
  return { atOnce, line: [...urgent, ...others] };
}

function isWithinTimeToListJobs(sentAt: Instant, now: Instant): boolean {
  const waitedMs = now - sentAt;
  return waitedMs >= 0 && waitedMs < TIME_TO_LIST_JOBS_OF_ROUND_MS;
}

function chooseNextOfLine(
  line: readonly RoundInLine[],
  sentRounds: readonly JobsOfSentRound[],
  now: Instant,
): NextOfLine {
  const [first] = line;
  if (first === undefined) return { kind: "line_empty" };
  if (sentRounds.some(({ kind }) => kind === "job_waits")) return { kind: "held_by_waiting_job" };
  if (sentRounds.some((jobs) => jobs.kind === "not_listed" && isWithinTimeToListJobs(jobs.sentAt, now))) {
    return { kind: "held_by_jobs_not_listed" };
  }
  return { kind: "send", round: first };
}

export function chooseRoundsToSendNow(
  { atOnce, line }: OrderOfRounds,
  sentRounds: readonly JobsOfSentRound[],
  now: Instant,
): RoundsToSendNow {
  return { atOnce, next: chooseNextOfLine(line, sentRounds, now) };
}
