import type { Policy } from "../policy/policy.ts";
import type { StreamId } from "../shared/ids.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import type { EventOf } from "../state/evolution.ts";
import type { OutsideCause, WhyTriedNow } from "../state/refused-round.ts";
import { growPause } from "./effect-tries.ts";
import { evenOutIdsAndNumbers } from "./shared-cause.ts";

type CauseAtGate = Extract<OutsideCause, { readonly kind: "gate" }>;

export type CauseThatStopped = CauseAtGate | { readonly kind: "no_gate"; readonly wordsOfRun: string };

type KnownOfStream = {
  readonly id: StreamId;
  readonly cause: CauseThatStopped;
  readonly firstStoppedAt: Instant;
  readonly triesMade: number;
};

type ParkedOutside = KnownOfStream & {
  readonly status: "parked";
  readonly lastRefusedAt: Instant;
  readonly lastParkedAt: Instant;
};

export type StoppedOutside = ParkedOutside | (KnownOfStream & { readonly status: "being_tried" });

export type PassSeen = { readonly at: Instant } & (
  | {
      readonly kind: "told_by_stream";
      readonly stream: StreamId;
      readonly event: EventOf<"ChecksAwaited" | "GatesPassed">;
    }
  | { readonly kind: "trunk_rehearsed" }
  | { readonly kind: "trunk_read_at_remote" }
  | { readonly kind: "run_of_try"; readonly stream: StreamId; readonly wordsOfRun: string }
);

export type TurnOfOutsideTry =
  | { readonly kind: "due"; readonly at: Instant; readonly because: WhyTriedNow }
  | {
      readonly kind: "waits_for_first";
      readonly first: StreamId;
      readonly triesMade: number;
      readonly areTriesOver: boolean;
    }
  | { readonly kind: "tries_over"; readonly triesMade: number; readonly since: Instant };

type SeenInProject = {
  readonly stopped: readonly StoppedOutside[];
  readonly passes: readonly PassSeen[];
  readonly streams: readonly StreamId[];
};

function haveRunsSaidSame(one: string, other: string, streams: readonly StreamId[]): boolean {
  return evenOutIdsAndNumbers(one, streams) === evenOutIdsAndNumbers(other, streams);
}

function isSameOutsideCause(
  one: CauseThatStopped,
  other: CauseThatStopped,
  streams: readonly StreamId[],
): boolean {
  if (one.kind === "no_gate") {
    return other.kind === "no_gate" && haveRunsSaidSame(one.wordsOfRun, other.wordsOfRun, streams);
  }
  return other.kind === "gate" && one.gate === other.gate && one.judgedBy === other.judgedBy;
}

function hasGatePassedHere(gate: string, pass: PassSeen): boolean {
  if (pass.kind !== "told_by_stream") return pass.kind === "trunk_rehearsed";
  const { event } = pass;
  if (event.purpose === "change") return false;
  if (event.type === "ChecksAwaited") return true;
  return event.remote !== true && event.gates?.includes(gate) === true;
}

function hasRemotePassed(pass: PassSeen): boolean {
  if (pass.kind !== "told_by_stream") return pass.kind === "trunk_read_at_remote";
  return pass.event.type === "GatesPassed" && pass.event.remote === true;
}

function isPassOfCause(cause: CauseThatStopped, pass: PassSeen, streams: readonly StreamId[]): boolean {
  if (cause.kind === "no_gate") {
    return pass.kind === "run_of_try" && haveRunsSaidSame(cause.wordsOfRun, pass.wordsOfRun, streams);
  }
  return cause.judgedBy === "checks" ? hasRemotePassed(pass) : hasGatePassedHere(cause.gate, pass);
}

function sayWhereCauseIsGone(pass: PassSeen): WhyTriedNow {
  return "stream" in pass ? { kind: "gone_on_stream", stream: pass.stream } : { kind: "gone_on_trunk" };
}

function findFirstPassSinceRefusal(
  { cause, lastRefusedAt }: ParkedOutside,
  { passes, streams }: SeenInProject,
): PassSeen | undefined {
  return passes
    .filter((pass) => pass.at > lastRefusedAt && isPassOfCause(cause, pass, streams))
    .toSorted((one, other) => one.at - other.at)
    .at(0);
}

function findStreamTriedBefore(
  parked: ParkedOutside,
  { stopped, streams }: SeenInProject,
): StoppedOutside | undefined {
  const byName = stopped.map(({ id }) => id).toSorted();
  const [first] = stopped
    .filter(({ cause }) => isSameOutsideCause(parked.cause, cause, streams))
    .toSorted(
      (one, other) =>
        one.firstStoppedAt - other.firstStoppedAt || byName.indexOf(one.id) - byName.indexOf(other.id),
    );
  return first === parked ? undefined : first;
}

function findWhenWaitIsOver(
  { lastParkedAt, triesMade }: ParkedOutside,
  { firstWaitMinutes, maxWaitMinutes }: Policy["outsideTries"],
): Instant {
  const waitMinutes = growPause(firstWaitMinutes, maxWaitMinutes, triesMade);
  return InstantSchema.parse(lastParkedAt + waitMinutes * MS_PER_MINUTE);
}

function giveTurnToParked(
  parked: ParkedOutside,
  seen: SeenInProject,
  outsideTries: Policy["outsideTries"],
): TurnOfOutsideTry {
  const { triesMade, firstStoppedAt, lastParkedAt } = parked;
  if (triesMade >= outsideTries.times) return { kind: "tries_over", triesMade, since: firstStoppedAt };
  const pass = findFirstPassSinceRefusal(parked, seen);
  if (pass !== undefined) {
    const at = InstantSchema.parse(Math.max(pass.at, lastParkedAt));
    return { kind: "due", at, because: sayWhereCauseIsGone(pass) };
  }
  const first = findStreamTriedBefore(parked, seen);
  if (first === undefined) {
    return { kind: "due", at: findWhenWaitIsOver(parked, outsideTries), because: { kind: "wait_over" } };
  }
  const areTriesOver = first.status === "parked" && first.triesMade >= outsideTries.times;
  return { kind: "waits_for_first", first: first.id, triesMade: first.triesMade, areTriesOver };
}

export function giveTurnsToOutsideTries(
  stopped: readonly StoppedOutside[],
  passes: readonly PassSeen[],
  { outsideTries }: Pick<Policy, "outsideTries">,
): ReadonlyMap<StreamId, TurnOfOutsideTry> {
  const streamsOfTries = passes.flatMap((pass) => (pass.kind === "run_of_try" ? [pass.stream] : []));
  const streams = [...stopped.map(({ id }) => id), ...streamsOfTries];
  const parked = stopped.filter((stream) => stream.status === "parked");
  return new Map(
    parked.map((stream) => [stream.id, giveTurnToParked(stream, { stopped, passes, streams }, outsideTries)]),
  );
}
