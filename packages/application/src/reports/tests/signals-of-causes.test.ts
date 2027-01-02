import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { askStreamAfter } from "../../testing/after.ts";
import { handClock } from "../../testing/clocks.ts";
import { NO_REPLAN_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan } from "../../testing/requests.ts";
import { historyToldBy, SINCE, signalsOfKind, UNTIL } from "../../testing/signals.ts";
import { parked } from "../../testing/stored.ts";
import { MAX_CAUSE_CHARS } from "../signals-of-parks.ts";

const table = StreamIdSchema.parse("table");
const page = StreamIdSchema.parse("page");
const filter = StreamIdSchema.parse("filter");
const exported = StreamIdSchema.parse("export");

const DISK = "The disk is full.";
const resumed = { type: "StreamResumed" };

const causesIn = (...histories: Readonly<ReturnType<typeof historyToldBy>>[]) =>
  signalsOfKind("parked_streams", histories);

const parkOf = (id: string, detail: string, instant = SINCE, reason = "effect_failed") =>
  historyToldBy(id, [[instant, parked(detail, reason), "boros"]]);

const behind = (cameAfter: string, chainRoot?: string) => ({
  ...parked("Another ended.", "after_ended"),
  cameAfter,
  chainRoot,
});

const parkBehind = (id: string, instant: number, cameAfter: string, chainRoot?: string) =>
  historyToldBy(id, [[instant, behind(cameAfter, chainRoot), "boros"]]);

const cause = (named: string[], told: object = {}) => ({
  kind: "parked_streams",
  streams: { count: named.length, named },
  reason: "effect_failed",
  firstWords: DISK,
  times: named.length,
  parkedBehind: 0,
  ...told,
});

describe("one cause that parked streams", () => {
  it("is told with how many times it did, in how many streams, and how many were parked behind them", () => {
    const books = historyToldBy("books", [
      [SINCE, parked(DISK, "effect_failed"), "boros"],
      [SINCE + 1, resumed, "boros"],
      [SINCE + 2, parked(DISK, "effect_failed"), "boros"],
    ]);
    expect(
      causesIn(
        books,
        parkOf("maps", DISK, SINCE + 1),
        parkBehind("page", SINCE + 3, "books"),
        parkBehind("filter", SINCE + 3, "page", "books"),
        parkBehind("export", SINCE + 3, "filter", "books"),
        parkBehind("notes", SINCE + 3, "maps"),
      ),
    ).toStrictEqual([cause(["books", "maps"], { times: 3, parkedBehind: 4 })]);
  });

  it("is told with a chain of three streams that boros parked behind the one it parked", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock(SINCE) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, table, oneStep);
    await askStreamAfter(app, page, [table]);
    await askStreamAfter(app, filter, [page]);
    await askStreamAfter(app, exported, [filter]);

    await runUntilIdle(app);

    const histories = await Promise.all([table, page, filter, exported].map((id) => historyOf(app, id)));
    expect(causesIn(...histories)).toStrictEqual([
      cause(["table"], {
        reason: "attempts_exhausted",
        firstWords: "No try of the step passed.",
        parkedBehind: 3,
      }),
    ]);
  });

  it("is one when its words differ in ids, commits, addresses and numbers alone", () => {
    const words = (id: string, commit: string, address: string, count: number) =>
      `The push of ${commit} to boros/${id} aborted at ${address} after ${count} tries.`;
    const first = words("books", "9f86d08", "0x7ff8", 3);
    expect(
      causesIn(
        parkOf("maps", words("maps", "c01dbee5aa", "0xbeef", 1_204), SINCE + 1),
        parkOf("books", first),
      ),
    ).toStrictEqual([cause(["books", "maps"], { firstWords: first })]);
  });

  it("is one when a stream is named by a word that both say", () => {
    const words = "The gate rules could not run.";
    expect(causesIn(parkOf("rules", words), parkOf("maps", words))).toStrictEqual([
      cause(["rules", "maps"], { firstWords: words }),
    ]);
  });

  it("is another when the words or the reason are others", () => {
    const signals = causesIn(
      parkOf("books", DISK),
      parkOf("maps", "The disk is lost."),
      parkOf("notes", DISK, SINCE, "could_not_run"),
    );
    expect(signals).toStrictEqual([
      cause(["books"]),
      cause(["maps"], { firstWords: "The disk is lost." }),
      cause(["notes"], { reason: "could_not_run" }),
    ]);
  });

  it("is known by its first words, and by no word after them", () => {
    const start = `It printed ${"x".repeat(MAX_CAUSE_CHARS)}`.slice(0, MAX_CAUSE_CHARS - 1);
    const parkedWithEnds = (one: string, other: string) =>
      causesIn(parkOf("books", `${start}${one}`), parkOf("maps", `${start}${other}`));
    expect(parkedWithEnds("y", "z")).toHaveLength(2);
    expect(parkedWithEnds("ya", "yb")).toStrictEqual([
      cause(["books", "maps"], { firstWords: `${start.slice(0, MAX_CAUSE_CHARS - " [cut]".length)} [cut]` }),
    ]);
  });

  it("is one, told on one line, wherever its lines end", () => {
    const broken = parkOf("maps", "The disk\n  is full.");
    expect(causesIn(broken, parkOf("books", DISK))).toStrictEqual([cause(["maps", "books"])]);
  });

  it.each(["after_ended", "cancelled", "needs_authorization"])("is never a park as %s", (reason) => {
    expect(causesIn(parkOf("books", "It ended.", SINCE, reason))).toEqual([]);
  });

  it("counts a park at either end of the days and none a millisecond outside", () => {
    const parks = [SINCE - 1, SINCE, UNTIL, UNTIL + 1].map((instant, index) =>
      parkOf(`at-${index}`, DISK, instant),
    );
    expect(causesIn(...parks)).toStrictEqual([cause(["at-1", "at-2"])]);
  });

  it("comes first when it parked the most streams, with those behind them", () => {
    expect(
      causesIn(
        parkOf("books", DISK),
        parkOf("maps", DISK),
        parkOf("table", "The remote is away."),
        parkBehind("page", SINCE, "table"),
        parkBehind("filter", SINCE, "page", "table"),
      ),
    ).toStrictEqual([
      cause(["table"], { firstWords: "The remote is away.", parkedBehind: 2 }),
      cause(["books", "maps"]),
    ]);
  });
});

describe("a stream that was parked behind another", () => {
  it("is counted under what had parked that one by then", () => {
    const parkedTwice = historyToldBy("table", [
      [SINCE, parked(DISK, "effect_failed"), "boros"],
      [SINCE + 10, resumed, "boros"],
      [SINCE + 20, parked("The remote is away.", "effect_failed"), "boros"],
    ]);
    expect(causesIn(parkedTwice, parkBehind("page", SINCE + 19, "table"))).toStrictEqual([
      cause(["table"], { parkedBehind: 1 }),
      cause(["table"], { firstWords: "The remote is away." }),
    ]);
    expect(causesIn(parkedTwice, parkBehind("page", SINCE + 20, "table"))).toStrictEqual([
      cause(["table"], { firstWords: "The remote is away.", parkedBehind: 1 }),
      cause(["table"]),
    ]);
  });

  it("is counted once however often it was parked so, and not when the cause parked it too", () => {
    const parkedBehindTwice = historyToldBy("page", [
      [SINCE + 1, behind("table"), "boros"],
      [SINCE + 2, behind("table", "table"), "boros"],
    ]);
    const parkedByItToo = historyToldBy("filter", [
      [SINCE + 1, behind("table"), "boros"],
      [SINCE + 2, resumed, "boros"],
      [SINCE + 3, parked(DISK, "effect_failed"), "boros"],
    ]);
    expect(causesIn(parkOf("table", DISK), parkedBehindTwice, parkedByItToo)).toStrictEqual([
      cause(["table", "filter"], { parkedBehind: 1 }),
    ]);
  });

  it("is no signal, and counted under none, when the other was cancelled or was parked before the days", () => {
    const cancelledAfterItsPark = historyToldBy("table", [
      [SINCE, parked(DISK, "effect_failed"), "boros"],
      [SINCE + 1, parked("It was dropped.", "cancelled")],
    ]);
    expect(causesIn(cancelledAfterItsPark, parkBehind("page", SINCE + 2, "table"))).toStrictEqual([
      cause(["table"]),
    ]);
    expect(causesIn(parkOf("table", DISK, SINCE - 1), parkBehind("page", SINCE, "table"))).toEqual([]);
  });
});
