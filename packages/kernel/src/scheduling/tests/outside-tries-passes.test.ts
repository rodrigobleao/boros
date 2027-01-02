import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { MS_PER_MINUTE } from "../../shared/units.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { parkedOutside, stopByGate, stopWithNoGate, turnsByStream } from "../../testing/stops-outside.ts";
import type { CauseThatStopped, PassSeen } from "../outside-tries-in-turn.ts";

const TRIES = { times: 4, firstWaitMinutes: 10, maxWaitMinutes: 45 };
const REFUSED_AT = 8_000_000;
const PARKED_AT = 9_000_000;
const PASSED_AT = 9_500_000;
const PASSING_STREAM = "atlas";
const ON_TRUNK = { kind: "gone_on_trunk" };
const ON_STREAM = { kind: "gone_on_stream", stream: PASSING_STREAM };
const TESTS_HERE = stopByGate("tests");
const TESTS_AT_REMOTE = stopByGate("tests", "checks");
const LOADED = stopWithNoGate("The machine of books is loaded: 97.");

const parkedFor = (cause: CauseThatStopped) =>
  ({
    cause,
    firstStoppedAt: 5_000_000,
    triesMade: 0,
    lastRefusedAt: REFUSED_AT,
    lastParkedAt: PARKED_AT,
  }) as const;

function toldByStream(body: object, passedAt = PASSED_AT, stream = PASSING_STREAM): PassSeen {
  const event = StreamEventSchema.parse(body);
  if (event.type !== "ChecksAwaited" && event.type !== "GatesPassed") throw new Error(event.type);
  return {
    kind: "told_by_stream",
    at: InstantSchema.parse(passedAt),
    stream: StreamIdSchema.parse(stream),
    event,
  };
}

const rehearsedAt = (passedAt: number): PassSeen => ({
  kind: "trunk_rehearsed",
  at: InstantSchema.parse(passedAt),
});
const TRUNK_READ: PassSeen = { kind: "trunk_read_at_remote", at: InstantSchema.parse(PASSED_AT) };
const finishedRun = (wordsOfRun: string, stream = PASSING_STREAM): PassSeen => ({
  kind: "run_of_try",
  at: InstantSchema.parse(PASSED_AT),
  stream: StreamIdSchema.parse(stream),
  wordsOfRun,
});

const turnOfBooks = (cause: CauseThatStopped, ...passes: PassSeen[]) =>
  turnsByStream([parkedOutside("books", parkedFor(cause))], passes, TRIES)["books"];

function whyDueAfter(cause: CauseThatStopped, pass: PassSeen) {
  const turn = turnOfBooks(cause, pass);
  return turn?.kind === "due" ? turn.because : turn;
}

const WAIT_OVER = { kind: "wait_over" };
const testsPassedIn = (round: object) =>
  toldByStream({ type: "GatesPassed", gates: ["types", "tests"], ...round });

describe("a pass of the gate that refused a stream", () => {
  it("makes it due at once when it was seen after that refusal, and does nothing from before or at it", () => {
    const turns = [REFUSED_AT - 1, REFUSED_AT, REFUSED_AT + 1].map((passedAt) =>
      turnOfBooks(TESTS_HERE, rehearsedAt(passedAt)),
    );
    const byTheClock = { kind: "due", at: PARKED_AT + 10 * MS_PER_MINUTE, because: WAIT_OVER };
    expect(turns).toEqual([byTheClock, byTheClock, { kind: "due", at: PARKED_AT, because: ON_TRUNK }]);
  });

  it("makes it due at the pass, and never before its last park", () => {
    const instants = [PARKED_AT - 1, PARKED_AT, PARKED_AT + 1].map((passedAt) =>
      turnOfBooks(TESTS_HERE, rehearsedAt(passedAt)),
    );
    expect(instants).toEqual(
      [PARKED_AT, PARKED_AT, PARKED_AT + 1].map((dueAt) => ({ kind: "due", at: dueAt, because: ON_TRUNK })),
    );
  });

  it("is told by the earliest of those that came after the refusal", () => {
    const onStream = toldByStream({ type: "ChecksAwaited", purpose: "step" }, PASSED_AT + 5);
    const passes = [rehearsedAt(PASSED_AT + 9), onStream, rehearsedAt(REFUSED_AT - 1)];
    const due = { kind: "due", at: PASSED_AT + 5, because: ON_STREAM };
    expect(turnOfBooks(TESTS_HERE, ...passes)).toEqual(due);
    expect(turnOfBooks(TESTS_HERE, ...passes.toReversed())).toEqual(due);
  });

  it("makes every stream of its cause that it refused before due, first or not, while it has tries left", () => {
    const facts = { ...parkedFor(TESTS_HERE), firstStoppedAt: 5_000_001 };
    const stopped = [
      parkedOutside("books", { ...parkedFor(TESTS_HERE), triesMade: 4 }),
      parkedOutside("maps", { ...facts, triesMade: 3 }),
      parkedOutside("notes", { ...facts, lastRefusedAt: PASSED_AT }),
      parkedOutside("other", { ...facts, triesMade: 4 }),
    ];
    expect(turnsByStream(stopped, [rehearsedAt(PASSED_AT)], TRIES)).toEqual({
      books: { kind: "tries_over", triesMade: 4, since: 5_000_000 },
      maps: { kind: "due", at: PASSED_AT, because: ON_TRUNK },
      notes: { kind: "waits_for_first", first: "books", triesMade: 4, areTriesOver: true },
      other: { kind: "tries_over", triesMade: 4, since: 5_000_001 },
    });
  });
});

describe("a gate of this machine is seen to pass", () => {
  it.each(["step", "integration", "entry"])("by a round of the purpose %s that names it", (purpose) => {
    expect(whyDueAfter(TESTS_HERE, testsPassedIn({ purpose }))).toEqual(ON_STREAM);
  });

  it.each([
    ["names other gates", { purpose: "step", gates: ["types"] }],
    ["names no gate", { purpose: "step", gates: undefined }],
    ["judged the whole change", { purpose: "change" }],
    ["judged the whole change at the remote", { purpose: "change", remote: true }],
    ["ended at the remote, after its gates had passed here", { purpose: "step", remote: true }],
  ])("by no round that %s", (_how, round) => {
    expect(whyDueAfter(TESTS_HERE, testsPassedIn(round))).toEqual(WAIT_OVER);
  });

  it("when a round of a step or of a rebase goes on to the remote, and not when a whole change does", () => {
    const why = ["step", "integration", "change"].map((purpose) =>
      whyDueAfter(TESTS_HERE, toldByStream({ type: "ChecksAwaited", purpose })),
    );
    expect(why).toEqual([ON_STREAM, ON_STREAM, WAIT_OVER]);
  });

  it("by a rehearsal of the trunk, and neither by the trunk read at the remote nor by a run", () => {
    expect(whyDueAfter(TESTS_HERE, rehearsedAt(PASSED_AT))).toEqual(ON_TRUNK);
    expect(whyDueAfter(TESTS_HERE, TRUNK_READ)).toEqual(WAIT_OVER);
    expect(whyDueAfter(TESTS_HERE, finishedRun("tests"))).toEqual(WAIT_OVER);
  });
});

describe("a check at the remote is seen to pass", () => {
  it("by any round that passed there, and by no round that passed here", () => {
    expect(whyDueAfter(TESTS_AT_REMOTE, testsPassedIn({ purpose: "change", remote: true }))).toEqual(
      ON_STREAM,
    );
    expect(whyDueAfter(TESTS_AT_REMOTE, testsPassedIn({ purpose: "step", gates: [], remote: true }))).toEqual(
      ON_STREAM,
    );
    expect(whyDueAfter(TESTS_AT_REMOTE, testsPassedIn({ purpose: "step" }))).toEqual(WAIT_OVER);
  });

  it("by the trunk read there as passed", () => {
    expect(whyDueAfter(TESTS_AT_REMOTE, TRUNK_READ)).toEqual(ON_TRUNK);
  });

  it("neither when the gates of this machine passed, nor by a rehearsal, nor by a run", () => {
    const elsewhere = [
      toldByStream({ type: "ChecksAwaited", purpose: "step" }),
      rehearsedAt(PASSED_AT),
      finishedRun("tests"),
    ];
    expect(elsewhere.map((pass) => whyDueAfter(TESTS_AT_REMOTE, pass))).toEqual(
      elsewhere.map(() => WAIT_OVER),
    );
  });
});

describe("a cause with no gate is seen gone", () => {
  it("by a run that finished its work in a stream tried for the same cause, whatever the ids and the numbers", () => {
    const same = finishedRun("The machine of atlas is loaded: 12.");
    expect(whyDueAfter(LOADED, same)).toEqual(ON_STREAM);
  });

  it("by no run of a stream tried for another cause, and by no round of gates", () => {
    const others = [
      finishedRun("The disk of atlas is full: 12."),
      rehearsedAt(PASSED_AT),
      toldByStream({ type: "ChecksAwaited", purpose: "step" }),
      testsPassedIn({ purpose: "change", remote: true }),
      TRUNK_READ,
    ];
    expect(others.map((pass) => whyDueAfter(LOADED, pass))).toEqual(others.map(() => WAIT_OVER));
  });

  it("is not shared for the names of streams that only passed their gates, which are words of the runs here", () => {
    const facts = { ...parkedFor(stopWithNoGate("The memory is full.")), firstStoppedAt: 5_000_001 };
    const stopped = [
      parkedOutside("books", parkedFor(stopWithNoGate("The disk is full."))),
      parkedOutside("maps", facts),
    ];
    const passes = ["disk", "memory"].map((stream) =>
      toldByStream({ type: "ChecksAwaited", purpose: "step" }, PASSED_AT, stream),
    );
    const byTheClock = { kind: "due", at: PARKED_AT + 10 * MS_PER_MINUTE, because: WAIT_OVER };
    expect(turnsByStream(stopped, passes, TRIES)).toEqual({ books: byTheClock, maps: byTheClock });
  });
});
