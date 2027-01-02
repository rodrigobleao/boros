import type { Policy } from "../policy/policy.ts";
import {
  type CauseThatStopped,
  giveTurnsToOutsideTries,
  type PassSeen,
  type StoppedOutside,
  type TurnOfOutsideTry,
} from "../scheduling/outside-tries-in-turn.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import type { StreamEvent } from "../state/events.ts";
import type { EventOf } from "../state/evolution.ts";
import type { Progress } from "../state/progress.ts";
import { findStandingCause, type OutsideCause } from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";
import type { Turn } from "./walk.ts";

export function stopByGate(gate: string, judgedBy: "gates" | "checks" = "gates"): CauseThatStopped {
  return { kind: "gate", gate, judgedBy };
}

export function stopWithNoGate(wordsOfRun: string): CauseThatStopped {
  return { kind: "no_gate", wordsOfRun };
}

type FactsOfStop = {
  readonly cause: CauseThatStopped;
  readonly firstStoppedAt: number;
  readonly triesMade: number;
  readonly lastRefusedAt: number;
  readonly lastParkedAt: number;
};

export function parkedOutside(id: string, facts: FactsOfStop): StoppedOutside {
  return {
    ...facts,
    status: "parked",
    id: StreamIdSchema.parse(id),
    firstStoppedAt: InstantSchema.parse(facts.firstStoppedAt),
    lastRefusedAt: InstantSchema.parse(facts.lastRefusedAt),
    lastParkedAt: InstantSchema.parse(facts.lastParkedAt),
  };
}

export function triedOutside(
  id: string,
  { cause, firstStoppedAt, triesMade }: Pick<FactsOfStop, "cause" | "firstStoppedAt" | "triesMade">,
): StoppedOutside {
  return {
    status: "being_tried",
    id: StreamIdSchema.parse(id),
    cause,
    firstStoppedAt: InstantSchema.parse(firstStoppedAt),
    triesMade,
  };
}

export function turnsByStream(
  stopped: readonly StoppedOutside[],
  passes: readonly PassSeen[],
  outsideTries: Policy["outsideTries"],
): Record<string, TurnOfOutsideTry> {
  return Object.fromEntries(giveTurnsToOutsideTries(stopped, passes, { outsideTries }));
}

type Watched = { readonly stop: StoppedOutside | undefined; readonly lastRefusedAt: Instant };

const NOT_STOPPED: Watched = { stop: undefined, lastRefusedAt: InstantSchema.parse(0) };

function progressOf(state: StreamState): Progress | undefined {
  const at = state.status === "parked" ? state.at : state;
  return "outsideTries" in at ? at : undefined;
}

function countTriesMade(state: StreamState): number {
  return progressOf(state)?.outsideTries.made ?? 0;
}

function nameCauseWithWords(cause: OutsideCause, wordsOfRun: string): CauseThatStopped {
  return cause.kind === "gate" ? cause : { ...cause, wordsOfRun };
}

function isStillTried(cause: CauseThatStopped, event: StreamEvent, after: StreamState): boolean {
  if (cause.kind === "no_gate") return event.type !== "RunSucceeded";
  const tries = progressOf(after)?.outsideTries;
  const parts = cause.judgedBy === "checks" ? (["checks"] as const) : (["gates", "entry"] as const);
  return (
    tries !== undefined &&
    parts.some((refusedBy) => findStandingCause(tries, { gate: cause.gate, refusedBy }) !== undefined)
  );
}

type Happening = {
  readonly stream: StreamId;
  readonly event: StreamEvent;
  readonly after: StreamState;
  readonly at: Instant;
};

function stopAfterPark(
  { stop, lastRefusedAt }: Watched,
  { stream, after, at }: Happening,
  { outsideCause, detail }: EventOf<"StreamParked">,
): StoppedOutside | undefined {
  if (outsideCause === undefined) return undefined;
  const cause = nameCauseWithWords(outsideCause, detail);
  const isStoppedAgain = stop !== undefined && nameCauseForTest(stop.cause) === nameCauseForTest(cause);
  return parkedOutside(stream, {
    cause,
    firstStoppedAt: isStoppedAgain ? stop.firstStoppedAt : at,
    triesMade: countTriesMade(after),
    lastRefusedAt: cause.kind === "gate" ? lastRefusedAt : at,
    lastParkedAt: at,
  });
}

function watchEvent(known: Watched, happening: Happening): Watched {
  const { stop, lastRefusedAt } = known;
  const { stream, event, after, at } = happening;
  if (event.type === "GatesFailed") return { stop, lastRefusedAt: at };
  if (event.type === "StreamParked") return { stop: stopAfterPark(known, happening, event), lastRefusedAt };
  if (stop === undefined) return known;
  if (event.type === "StreamResumed") {
    const tried = triedOutside(stream, { ...stop, triesMade: countTriesMade(after) });
    return { stop: event.outsideTry === undefined ? undefined : tried, lastRefusedAt };
  }
  const isOver = stop.status === "being_tried" && !isStillTried(stop.cause, event, after);
  return { stop: isOver ? undefined : stop, lastRefusedAt };
}

export function nameCauseForTest(cause: CauseThatStopped): string {
  if (cause.kind === "gate") return `${cause.gate} of the ${cause.judgedBy}`;
  return cause.wordsOfRun.replace(/\d+/g, "#");
}

function listPassesToldBy({ stop }: Watched, { stream, event, at }: Happening): PassSeen[] {
  switch (event.type) {
    case "ChecksAwaited":
    case "GatesPassed":
      return [{ kind: "told_by_stream", at, stream, event }];
    case "TrunkPassed":
      return [{ kind: "trunk_read_at_remote", at }];
    case "RunSucceeded":
      if (stop?.status !== "being_tried" || stop.cause.kind !== "no_gate") return [];
      return [{ kind: "run_of_try", at, stream, wordsOfRun: stop.cause.wordsOfRun }];
    default:
      return [];
  }
}

export type MomentOfProject = {
  readonly stopped: readonly StoppedOutside[];
  readonly passes: readonly PassSeen[];
};

const MS_BETWEEN_TURNS = 60_000;

export function listMomentsAfterParks(
  walks: Readonly<Record<string, readonly Turn[]>>,
  turnsOfRehearsals: readonly number[],
): MomentOfProject[] {
  const happened = Object.entries(walks)
    .flatMap(([name, turns]) =>
      turns.flatMap(({ events, after }, turn) => {
        const at = InstantSchema.parse((turn + 1) * MS_BETWEEN_TURNS);
        return events.map((event) => ({ stream: StreamIdSchema.parse(name), event, after, at }));
      }),
    )
    .toSorted((one, other) => one.at - other.at);
  const rehearsals = turnsOfRehearsals.map(
    (turn): PassSeen => ({ kind: "trunk_rehearsed", at: InstantSchema.parse(turn * MS_BETWEEN_TURNS) }),
  );
  const watched = new Map<StreamId, Watched>();
  const passes: PassSeen[] = [];
  return happened.flatMap((happening) => {
    const known = watched.get(happening.stream) ?? NOT_STOPPED;
    passes.push(...listPassesToldBy(known, happening));
    watched.set(happening.stream, watchEvent(known, happening));
    if (happening.event.type !== "StreamParked") return [];
    const stopped = [...watched.values()].flatMap(({ stop }) => (stop ? [stop] : []));
    const rehearsed = rehearsals.filter(({ at }) => at <= happening.at);
    return [{ stopped, passes: [...passes, ...rehearsed] }];
  });
}
