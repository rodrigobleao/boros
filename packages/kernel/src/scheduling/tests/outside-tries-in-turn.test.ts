import { describe, expect, it } from "vitest";
import { MS_PER_MINUTE } from "../../shared/units.ts";
import {
  parkedOutside,
  stopByGate,
  stopWithNoGate,
  triedOutside,
  turnsByStream,
} from "../../testing/stops-outside.ts";

const TRIES = { times: 4, firstWaitMinutes: 10, maxWaitMinutes: 45 };
const PARKED_AT = 9_000_000;
const TESTS_HERE = stopByGate("tests");

const STOPPED_BY_TESTS = {
  cause: TESTS_HERE,
  firstStoppedAt: 5_000_000,
  triesMade: 0,
  lastRefusedAt: 8_000_000,
  lastParkedAt: PARKED_AT,
};

const books = parkedOutside("books", STOPPED_BY_TESTS);
const mapsAfter = parkedOutside("maps", { ...STOPPED_BY_TESTS, firstStoppedAt: 5_000_001 });

const waitOver = (minutes: number, parkedAt = PARKED_AT) => ({
  kind: "due",
  at: parkedAt + minutes * MS_PER_MINUTE,
  because: { kind: "wait_over" },
});
const waitsFor = (first: string, triesMade = 0, areTriesOver = false) => ({
  kind: "waits_for_first",
  first,
  triesMade,
  areTriesOver,
});

describe("a stream parked alone for an outside cause", () => {
  it("is due when a wait since its last park is over, which doubles with each try up to the longest", () => {
    const waited = [0, 1, 2, 3, 4].map(
      (triesMade) =>
        turnsByStream([parkedOutside("books", { ...STOPPED_BY_TESTS, triesMade })], [], {
          ...TRIES,
          times: 5,
        })["books"],
    );
    expect(waited).toEqual([10, 20, 40, 45, 45].map((minutes) => waitOver(minutes)));
  });

  it("waits from the last park, and neither from the first stop nor from the refusal", () => {
    const parkedLater = parkedOutside("books", { ...STOPPED_BY_TESTS, lastParkedAt: PARKED_AT + 7 });
    expect(turnsByStream([parkedLater], [], TRIES)).toEqual({ books: waitOver(10, PARKED_AT + 7) });
  });

  it("reaches the longest wait exactly when the doubled one is as long", () => {
    const stopped = [parkedOutside("books", { ...STOPPED_BY_TESTS, triesMade: 2 })];
    const waits = [39, 40, 41].map(
      (maxWaitMinutes) => turnsByStream(stopped, [], { ...TRIES, maxWaitMinutes })["books"],
    );
    expect(waits).toEqual([waitOver(39), waitOver(40), waitOver(40)]);
  });

  it("has its tries over at their number, with how many there were and since when", () => {
    const turns = [3, 4, 5].map(
      (triesMade) =>
        turnsByStream([parkedOutside("books", { ...STOPPED_BY_TESTS, triesMade })], [], TRIES)["books"],
    );
    expect(turns).toEqual([
      waitOver(45),
      { kind: "tries_over", triesMade: 4, since: 5_000_000 },
      { kind: "tries_over", triesMade: 5, since: 5_000_000 },
    ]);
  });

  it("is never due when the policy gives no try, also once the cause was seen gone", () => {
    const rehearsed = { kind: "trunk_rehearsed", at: books.firstStoppedAt } as const;
    const passes = [{ ...rehearsed, at: mapsAfter.firstStoppedAt }, rehearsed];
    const refusedBefore = parkedOutside("notes", { ...STOPPED_BY_TESTS, lastRefusedAt: 1 });
    const over = { kind: "tries_over", triesMade: 0 };
    expect(turnsByStream([books, mapsAfter, refusedBefore], passes, { ...TRIES, times: 0 })).toEqual({
      books: { ...over, since: 5_000_000 },
      maps: { ...over, since: 5_000_001 },
      notes: { ...over, since: 5_000_000 },
    });
  });
});

describe("the streams that one outside cause stopped", () => {
  it("wait for the one that stopped for it first, whatever their own waits and the order they are given in", () => {
    const first = parkedOutside("zebra", { ...STOPPED_BY_TESTS, triesMade: 1, lastParkedAt: PARKED_AT + 9 });
    const turns = { zebra: waitOver(20, PARKED_AT + 9), maps: waitsFor("zebra", 1) };
    expect(turnsByStream([first, mapsAfter], [], TRIES)).toEqual(turns);
    expect(turnsByStream([mapsAfter, first], [], TRIES)).toEqual(turns);
  });

  it("have as their first the one that stopped an instant earlier, and by name when they stopped at once", () => {
    const turnsWhenMapsStoppedAt = (firstStoppedAt: number) => {
      const maps = parkedOutside("maps", { ...STOPPED_BY_TESTS, firstStoppedAt });
      const turns = turnsByStream([maps, books], [], TRIES);
      expect(turnsByStream([books, maps], [], TRIES)).toEqual(turns);
      return turns;
    };
    const booksFirst = { books: waitOver(10), maps: waitsFor("books") };
    expect(turnsWhenMapsStoppedAt(4_999_999)).toEqual({ books: waitsFor("maps"), maps: waitOver(10) });
    expect(turnsWhenMapsStoppedAt(5_000_000)).toEqual(booksFirst);
    expect(turnsWhenMapsStoppedAt(5_000_001)).toEqual(booksFirst);
  });

  it("go on waiting for the first while its try is under way, also its last one, which gets no answer itself", () => {
    const trying = (triesMade: number) => triedOutside("atlas", { ...STOPPED_BY_TESTS, triesMade });
    const earlier = (triesMade: number) => ({ ...trying(triesMade), firstStoppedAt: books.firstStoppedAt });
    expect(turnsByStream([mapsAfter, earlier(1)], [], TRIES)).toEqual({ maps: waitsFor("atlas", 1) });
    expect(turnsByStream([mapsAfter, earlier(4)], [], TRIES)).toEqual({ maps: waitsFor("atlas", 4) });
  });

  it("do not begin their tries when those of the first are over, and name it with its count", () => {
    const spent = parkedOutside("books", { ...STOPPED_BY_TESTS, triesMade: 4 });
    expect(turnsByStream([spent, mapsAfter], [], TRIES)).toEqual({
      books: { kind: "tries_over", triesMade: 4, since: 5_000_000 },
      maps: waitsFor("books", 4, true),
    });
  });

  it("have their next one as the first once the first is no longer stopped or tried for that cause", () => {
    const notes = parkedOutside("notes", { ...STOPPED_BY_TESTS, firstStoppedAt: 5_000_002 });
    const elsewhere = parkedOutside("books", { ...STOPPED_BY_TESTS, cause: stopByGate("lint") });
    const turns = { maps: waitOver(10), notes: waitsFor("maps") };
    expect(turnsByStream([notes, mapsAfter], [], TRIES)).toEqual(turns);
    expect(turnsByStream([elsewhere, notes, mapsAfter], [], TRIES)).toEqual({
      ...turns,
      books: waitOver(10),
    });
  });

  it("have their own tries over when they spent them, though the first has some left", () => {
    const spent = parkedOutside("maps", { ...STOPPED_BY_TESTS, firstStoppedAt: 5_000_001, triesMade: 4 });
    expect(turnsByStream([books, spent], [], TRIES)).toEqual({
      books: waitOver(10),
      maps: { kind: "tries_over", triesMade: 4, since: 5_000_001 },
    });
  });
});

describe("two streams have the same outside cause", () => {
  const isSame = (one: ReturnType<typeof stopByGate>, other: ReturnType<typeof stopByGate>) => {
    const later = { ...STOPPED_BY_TESTS, cause: other, firstStoppedAt: 5_000_001 };
    const turns = turnsByStream(
      [parkedOutside("books", { ...STOPPED_BY_TESTS, cause: one }), parkedOutside("maps", later)],
      [],
      TRIES,
    );
    return turns["maps"]?.kind === "waits_for_first";
  };

  it("when the same gate refused both in the same place, and not when either differs", () => {
    expect(isSame(TESTS_HERE, stopByGate("tests"))).toBe(true);
    expect(isSame(stopByGate("tests", "checks"), stopByGate("tests", "checks"))).toBe(true);
    expect(isSame(TESTS_HERE, stopByGate("lint"))).toBe(false);
    expect(isSame(TESTS_HERE, stopByGate("tests", "checks"))).toBe(false);
  });

  it("when no gate refused them and their runs said the same but for ids, numbers and addresses", () => {
    const said = (stream: string, count: number, address: string) =>
      stopWithNoGate(`The run of ${stream} found ${count} programs aborted at ${address}.`);
    expect(isSame(said("books", 12, "0x1f"), said("maps", 7, "0xbeef"))).toBe(true);
    expect(isSame(said("books", 12, "0x1f"), stopWithNoGate("The disk is full."))).toBe(false);
  });

  it("never when a gate refused only one of them, whatever its run said", () => {
    expect(isSame(TESTS_HERE, stopWithNoGate("tests"))).toBe(false);
    expect(isSame(stopWithNoGate("tests"), TESTS_HERE)).toBe(false);
  });
});
