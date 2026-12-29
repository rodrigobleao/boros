import {
  type Instant,
  MICRO_USD_PER_USD,
  MS_PER_DAY,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  type StreamId,
} from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { medianOf } from "../shared/median.ts";
import { type Days, nameFirstStreams, type SignalOfKind } from "./signal.ts";

export const LEAST_COST_TOLD_MICRO_USD = MICRO_USD_PER_USD;
export const TIMES_THE_USUAL_COST = 5;
export const DAYS_OF_THE_USUAL_COST = 7;
export const SHORTEST_USUAL_SESSION_MS = 30 * MS_PER_SECOND;
export const FEWEST_USUAL_SESSIONS = 20;

type Session = {
  readonly stream: StreamId;
  readonly at: Instant;
  readonly costMicroUsd: number;
  readonly durationMs: number;
  readonly microUsdPerMinute: number;
};

function listSessionsOfKnownCost(history: readonly StoredEvent[]): Session[] {
  return history.flatMap(({ body, meta }) => {
    if (!("usage" in body) || body.usage === undefined || body.usage.notKnown) return [];
    const { costMicroUsd, durationMs } = body.usage;
    const minutes = Math.max(durationMs, MS_PER_SECOND) / MS_PER_MINUTE;
    const microUsdPerMinute = costMicroUsd / minutes;
    return [{ stream: meta.stream, at: meta.occurredAt, costMicroUsd, durationMs, microUsdPerMinute }];
  });
}

function findUsualCostBefore(sessions: readonly Session[], since: Instant): number | undefined {
  const from = since - DAYS_OF_THE_USUAL_COST * MS_PER_DAY;
  const usual = sessions.filter(
    ({ at, durationMs }) => at >= from && at < since && durationMs >= SHORTEST_USUAL_SESSION_MS,
  );
  if (usual.length < FEWEST_USUAL_SESSIONS) return undefined;
  return medianOf(usual.map(({ microUsdPerMinute }) => microUsdPerMinute));
}

export function findCostlySessions(
  histories: readonly (readonly StoredEvent[])[],
  { since, until }: Days,
): SignalOfKind<"costly_session">[] {
  const sessions = histories.flatMap(listSessionsOfKnownCost);
  const usual = findUsualCostBefore(sessions, since);
  if (usual === undefined) return [];
  return sessions
    .filter(({ at }) => at >= since && at <= until)
    .filter(({ costMicroUsd }) => costMicroUsd >= LEAST_COST_TOLD_MICRO_USD)
    .filter(({ microUsdPerMinute }) => microUsdPerMinute > TIMES_THE_USUAL_COST * usual)
    .map(({ stream, at, costMicroUsd, durationMs, microUsdPerMinute }) => ({
      kind: "costly_session" as const,
      streams: nameFirstStreams([stream]),
      costMicroUsd,
      durationMs,
      microUsdPerMinute: Math.round(microUsdPerMinute),
      usualMicroUsdPerMinute: Math.round(usual),
      at,
    }))
    .sort((one, other) => other.costMicroUsd - one.costMicroUsd);
}
