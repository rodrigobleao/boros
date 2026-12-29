import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../../plan/run.ts";
import { streamId } from "../../testing/arbitraries.ts";
import {
  EVERY_FAILURE,
  gatesCouldNotRun,
  type HappenedToStream,
  happenedTo,
  logOfProject,
  setupCouldNotRun,
} from "../../testing/logs-of-project.ts";
import {
  type EventInLogOfProject,
  type FailuresToRead,
  FIRST_LINES_COMPARED,
  findCauseSharedByLastFailures,
  isFailureOfSharedCause,
} from "../shared-cause.ts";

type Changing = "stream" | "uuid" | "digest" | "number" | "address";
type Part = { readonly word: string } | { readonly changing: Changing };
type Drawn = Readonly<Record<Exclude<Changing, "stream">, string>>;

const word = fc.constantFrom("abort", "cannot open", "sandbox:", "spawn", "EPERM", "/data/ws/");
const changingBy = (...kinds: Changing[]) => fc.constantFrom(...kinds).map((changing) => ({ changing }));
const lineOf = (...kinds: Changing[]): fc.Arbitrary<Part[]> =>
  fc.array(
    fc.oneof(
      word.map((said) => ({ word: said })),
      changingBy(...kinds),
    ),
    { maxLength: 5 },
  );

const beginning = fc.tuple(
  lineOf("stream", "uuid", "digest"),
  fc.array(lineOf("stream", "uuid", "digest", "number", "address"), { maxLength: 8 }),
);

const hexadecimal = (from: number, upTo: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${from},${upTo}}$`));

const drawn: fc.Arbitrary<Drawn> = fc.record({
  uuid: fc.uuid(),
  digest: hexadecimal(16, 64),
  number: fc.oneof(
    fc.nat().map(String),
    fc.tuple(fc.nat(), fc.nat({ max: 99 })).map(([whole, rest]) => `${whole}.${rest}`),
  ),
  address: hexadecimal(1, 16).map((digits) => `0x${digits}`),
});

const streamNotNamedByANumber = streamId.filter((id) => !/^\d+$/.test(id));
const twoStreams = fc
  .tuple(streamNotNamedByANumber, streamNotNamedByANumber)
  .filter(([one, other]) => one !== other);

function sayLine(line: readonly Part[], stream: string, values: Drawn): string {
  const said = line.map((part) => {
    if ("word" in part) return part.word;
    return part.changing === "stream" ? stream : values[part.changing];
  });
  return said.join(" ");
}

type Beginning = readonly [howItEnded: Part[], printed: Part[][]];

const sayLines = ([howItEnded, printed]: Beginning, stream: string, values: Drawn) => [
  `exit code 134: ${sayLine(howItEnded, stream, values)}`,
  ...printed.map((line) => sayLine(line, stream, values)),
];

const causeIn = (happened: readonly HappenedToStream[], read = EVERY_FAILURE) =>
  findCauseSharedByLastFailures(logOfProject(happened), read);

describe("two streams that one command kept from running", () => {
  it("share a cause whatever their ids, the ids of boros, the numbers and the addresses in what was printed", async () => {
    await fc.assert(
      fc.property(beginning, twoStreams, drawn, drawn, (template, [one, other], values, otherValues) => {
        const linesOfLater = sayLines(template, other, otherValues);
        const happened = [
          setupCouldNotRun(one, "install", sayLines(template, one, values).join("\n")),
          gatesCouldNotRun(other, "install", linesOfLater.join("\n")),
        ];
        expect(causeIn(happened)).toEqual({
          gate: "install",
          firstLines: linesOfLater.slice(0, FIRST_LINES_COMPARED).join("\n"),
          streams: [one, other],
        });
      }),
    );
  });

  it("share none when one of the first lines says a word more, and still do when a later line does", async () => {
    await fc.assert(
      fc.property(beginning, twoStreams, drawn, fc.nat(), (template, [one, other], values, choice) => {
        const lines = sayLines(template, other, values);
        const changed = choice % lines.length;
        const withAWordMore = lines.map((line, index) => (index === changed ? `${line} unlike` : line));
        const happened = [
          gatesCouldNotRun(one, "rules", sayLines(template, one, values).join("\n")),
          gatesCouldNotRun(other, "rules", withAWordMore.join("\n")),
        ];
        expect(causeIn(happened) === undefined).toBe(changed < FIRST_LINES_COMPARED);
      }),
    );
  });

  it("share none when the command ended with another exit code, whatever the streams are named", async () => {
    const exitCode = fc.integer({ min: 0, max: 255 });
    const named = fc.oneof(streamId, exitCode.map(String));
    await fc.assert(
      fc.property(fc.tuple(named, named), exitCode, exitCode, ([one, other], code, otherCode) => {
        fc.pre(one !== other && code !== otherCode);
        const happened = [
          gatesCouldNotRun(one, "rules", `exit code ${code}\nIt printed nothing.`),
          gatesCouldNotRun(other, "rules", `exit code ${otherCode}\nIt printed nothing.`),
        ];
        expect(causeIn(happened)).toBeUndefined();
      }),
    );
  });
});

const SOME_STREAMS = ["books", "maps", "notes"];
const ABORTED = "exit code 134\nIt printed nothing.";
const LOST = "exit code 137\nThe machine was lost.";
const SETUP = "install";

const someStream = fc.constantFrom(...SOME_STREAMS);
const failure = fc
  .tuple(
    fc.constantFrom(setupCouldNotRun, gatesCouldNotRun),
    someStream,
    fc.constantFrom(SETUP, SETUP, "fetch"),
    fc.constantFrom(ABORTED, ABORTED, LOST),
  )
  .map(([couldNotRun, stream, gate, detail]) => couldNotRun(stream, gate, detail));
const gateFailure = fc
  .tuple(someStream, fc.constantFrom("rules", "rules", "lint"))
  .map(([stream, gate]) => gatesCouldNotRun(stream, gate, ABORTED));
const otherEvent = fc
  .tuple(
    someStream,
    fc.constantFrom<object>(
      { type: "GatesPassed", purpose: "step" },
      { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "done" },
      { type: "StreamResumed" },
      { type: "StreamResumed" },
    ),
  )
  .map(([stream, body]) => happenedTo(stream, body));

const lifeOfProject = fc.array(fc.oneof(failure, gateFailure, otherEvent), { maxLength: 14, size: "max" });
const whatToRead = fc.record({
  afterCursor: fc.nat({ max: 6 }),
  streamsLeftOut: fc
    .subarray(SOME_STREAMS, { maxLength: 1 })
    .map((ids) => new Set(ids.map((id) => happenedTo(id, { type: "StreamResumed" }).stream))),
  setupCommands: fc.constantFrom(new Set<string>(), new Set([SETUP, "fetch"])),
});

type Told = { stream: string; gate: string; detail: string; bySetup: boolean };
type RanSince = { round: boolean; run: boolean };

function isToldTwice(before: Told, now: Told, since: RanSince, setupCommands: ReadonlySet<string>): boolean {
  if (before.stream === now.stream || before.gate !== now.gate || before.detail !== now.detail) return false;
  const isSetup = before.bySetup || now.bySetup || setupCommands.has(now.gate);
  return isSetup ? !since.round && !since.run : !since.round;
}

function streamsSharingWhenReadForward(
  log: readonly EventInLogOfProject[],
  { afterCursor, streamsLeftOut, setupCommands }: FailuresToRead,
): readonly string[] | undefined {
  let before: Told | undefined;
  let since: RanSince = { round: false, run: false };
  let sharing: readonly string[] | undefined;
  for (const { cursor, event } of log) {
    const { type } = event.body;
    since = { round: since.round || type === "GatesPassed", run: since.run || type === "RunSucceeded" };
    if (!("gate" in event.body) || cursor <= afterCursor || streamsLeftOut.has(event.meta.stream)) continue;
    const { gate, detail } = event.body;
    const now = { stream: event.meta.stream, gate, detail, bySetup: type === "SetupCouldNotRun" };
    sharing =
      before && isToldTwice(before, now, since, setupCommands) ? [before.stream, now.stream] : undefined;
    before = now;
    since = { round: false, run: false };
  }
  return sharing;
}

describe("the cause that the events of a project tell, whatever happened to its streams", () => {
  it("is the one that a reader finds who goes through the log once, from its start", async () => {
    const seen = { shared: 0, none: 0 };
    await fc.assert(
      fc.property(lifeOfProject, whatToRead, (happened, read) => {
        const log = logOfProject(happened);
        const cause = findCauseSharedByLastFailures(log, read);
        expect(cause?.streams).toEqual(streamsSharingWhenReadForward(log, read));
        seen[cause === undefined ? "none" : "shared"] += 1;
      }),
      { numRuns: 1_000 },
    );
    expect(seen.shared).toBeGreaterThan(0);
    expect(seen.none).toBeGreaterThan(0);
  });

  it("is of two streams, and the last failure of each of them is of it", async () => {
    let shared = 0;
    await fc.assert(
      fc.property(lifeOfProject, (happened) => {
        const cause = causeIn(happened);
        if (cause === undefined) return;
        shared += 1;
        expect(new Set(cause.streams).size).toBe(2);
        for (const id of cause.streams) {
          const last = logOfProject(happened).findLast(
            ({ event }) => event.meta.stream === id && event.body.type.endsWith("CouldNotRun"),
          );
          expect(last && isFailureOfSharedCause(last.event, cause)).toBe(true);
        }
      }),
    );
    expect(shared).toBeGreaterThan(0);
  });
});
