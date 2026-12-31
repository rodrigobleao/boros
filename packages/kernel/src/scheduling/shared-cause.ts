import type { EventMeta } from "../envelope/event.ts";
import type { StreamId } from "../shared/ids.ts";
import type { StreamEvent } from "../state/events.ts";

export const FIRST_LINES_COMPARED = 5;

export const SHORTEST_DIGEST_EVENED_OUT_CHARS = 16;

const EVENED_OUT = "#";
const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const LONG_HEXADECIMAL_DIGEST = `[0-9a-f]{${SHORTEST_DIGEST_EVENED_OUT_CHARS},}`;
const HEXADECIMAL_ADDRESS = /\b0x[0-9a-f]+|\b(?=\d*[a-f])(?=[a-f]*\d)[0-9a-f]+\b/gi;
const NUMBER = /\d+(?:[.,]\d+)*/g;
const ONLY_DIGITS = /^\d+$/;

type EventOfStream = {
  readonly body: StreamEvent;
  readonly meta: Pick<EventMeta, "stream">;
};

export type EventInLogOfProject = { readonly cursor: number; readonly event: EventOfStream };

type CouldNotRun = Extract<StreamEvent, { readonly type: "SetupCouldNotRun" | "GatesCouldNotRun" }>;

type FailureInLog = EventInLogOfProject & { readonly event: { readonly body: CouldNotRun } };

export type SharedCause = {
  readonly gate: string;
  readonly firstLines: string;
  readonly streams: readonly [earlier: StreamId, later: StreamId];
};

export type FailuresToRead = {
  readonly afterCursor: number;
  readonly streamsLeftOut: ReadonlySet<StreamId>;
  readonly setupCommands: ReadonlySet<string>;
};

const ROUNDS_THAT_SHOW_THEIR_COMMANDS_RAN: ReadonlySet<StreamEvent["type"]> = new Set([
  "GatesPassed",
  "GatesFailed",
  "GatesAskedAgain",
]);

const RUNS_THAT_SHOW_THEIR_SETUP_RAN: ReadonlySet<StreamEvent["type"]> = new Set([
  "RunSucceeded",
  "RunFailed",
  "RunWithoutTurn",
  "RunOutOfReach",
  "RunPastLimit",
  "RunBlockedOutside",
  "RunPostponed",
]);

function hasSetupRunBefore(body: StreamEvent): boolean {
  if (body.type === "RequestCalledInvalid") return body.work === "run";
  if (body.type === "PlaceGiven") return body.work === undefined && body.agentBegan;
  return RUNS_THAT_SHOW_THEIR_SETUP_RAN.has(body.type);
}

export function isCouldNotRun(body: StreamEvent): body is CouldNotRun {
  return body.type === "SetupCouldNotRun" || body.type === "GatesCouldNotRun";
}

function isFailureInLog(placed: EventInLogOfProject): placed is FailureInLog {
  return isCouldNotRun(placed.event.body);
}

function firstLinesOfDetail(detail: string): string {
  return detail.split("\n").slice(0, FIRST_LINES_COMPARED).join("\n");
}

function patternOfIdsIn(streams: readonly StreamId[]): RegExp {
  const longestFirst = streams
    // why: a stream may be named by digits alone, and the exit code on the first line counts; held by "are of two causes when their exit codes differ, also when the streams are named by them"
    .filter((stream) => !ONLY_DIGITS.test(stream))
    .sort((one, other) => other.length - one.length);
  const anyId = [...longestFirst, UUID, LONG_HEXADECIMAL_DIGEST].join("|");
  return new RegExp(`(?<![0-9a-z])(?:${anyId})(?![0-9a-z])`, "gi");
}

function evenOutNumbers(line: string): string {
  return line.replace(HEXADECIMAL_ADDRESS, EVENED_OUT).replace(NUMBER, EVENED_OUT);
}

export function evenOutIdsAndNumbers(text: string, streams: readonly StreamId[]): string {
  return evenOutNumbers(text.replace(patternOfIdsIn(streams), EVENED_OUT));
}

function evenOutWhatRoundsChange(firstLines: string, ids: RegExp): string {
  const [howItEnded, ...printed] = firstLines.replace(ids, EVENED_OUT).split("\n");
  return [howItEnded, ...printed.map(evenOutNumbers)].join("\n");
}

export function isSameSharedCause(one: SharedCause, other: SharedCause): boolean {
  if (one.gate !== other.gate) return false;
  // why: a stream may be named by a word that the command prints whatever the stream; held by "are of one cause when a stream is named by a word that both print"
  const ids = patternOfIdsIn([one.streams[1], other.streams[1]]);
  return evenOutWhatRoundsChange(one.firstLines, ids) === evenOutWhatRoundsChange(other.firstLines, ids);
}

export function isFailureOfSharedCause({ body, meta }: EventOfStream, cause: SharedCause): boolean {
  if (!isCouldNotRun(body)) return false;
  const { gate, detail } = body;
  const streams = [meta.stream, meta.stream] as const;
  return isSameSharedCause({ gate, firstLines: firstLinesOfDetail(detail), streams }, cause);
}

function isProofThatCommandRan(body: StreamEvent, isSetupCommand: boolean): boolean {
  if (body.type === "ChecksAwaited") return body.purpose !== "change";
  if (ROUNDS_THAT_SHOW_THEIR_COMMANDS_RAN.has(body.type)) return true;
  return isSetupCommand && hasSetupRunBefore(body);
}

export function findCauseSharedByLastFailures(
  log: readonly EventInLogOfProject[],
  { afterCursor, streamsLeftOut, setupCommands }: FailuresToRead,
): SharedCause | undefined {
  const [earlier, later] = log
    .filter(isFailureInLog)
    .filter(({ cursor, event }) => cursor > afterCursor && !streamsLeftOut.has(event.meta.stream))
    .slice(-2);
  if (!earlier || !later || earlier.event.meta.stream === later.event.meta.stream) return undefined;
  const { gate, detail } = later.event.body;
  const cause: SharedCause = {
    gate,
    firstLines: firstLinesOfDetail(detail),
    streams: [earlier.event.meta.stream, later.event.meta.stream],
  };
  if (!isFailureOfSharedCause(earlier.event, cause)) return undefined;
  const isSetupCommand =
    setupCommands.has(gate) || [earlier, later].some(({ event }) => event.body.type === "SetupCouldNotRun");
  const between = log.slice(log.indexOf(earlier) + 1, log.indexOf(later));
  return between.some(({ event }) => isProofThatCommandRan(event.body, isSetupCommand)) ? undefined : cause;
}
