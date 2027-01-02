import { type WorkSummary, WorkSummarySchema } from "@boros/application";
import { MAX_SUMMARY_CHARS, MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { USAGE } from "../../constants.ts";
import { summaryLines } from "../summary.ts";

const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const window = { since: Date.UTC(2026, 11, 21), until: Date.UTC(2026, 11, 22) };

const waited = {
  kind: "waited_for_person",
  streams: { count: 3, named: ["trunk-rehearsal", "spend-analyst", "remote-checks-once"] },
  reason: "attempts_exhausted",
  firstWords: "The gate mutation shard 2 refused the whole change",
  waitedMs: 10.4 * MS_PER_HOUR,
};
const parked = {
  kind: "parked_streams",
  streams: { count: 3, named: ["books", "maps", "pens"] },
  reason: "effect_failed",
  firstWords: "The push was refused.",
  times: 4,
  parkedBehind: 14,
};
const costly = {
  kind: "costly_session",
  streams: { count: 1, named: ["books"] },
  costMicroUsd: 12_500_000,
  durationMs: 2 * MS_PER_MINUTE + 5_000,
  microUsdPerMinute: 6_000_000,
  usualMicroUsdPerMinute: 250_000,
  at: window.since + 3_000,
};
const refused = {
  kind: "refused_test_file",
  streams: { count: 6, named: ["a", "b", "c", "d", "e"] },
  path: "packages/shop/src/books.test.ts",
};

function parseSummaryWithSignals(signals: unknown[], signalsLeftOut: unknown[] = []): WorkSummary {
  return WorkSummarySchema.parse({
    window,
    merged: [],
    stopped: [],
    aboveAutonomy: [],
    assumptions: [],
    checksThatChangedTheirMind: [],
    signals,
    signalsLeftOut,
    consumed: { usage: NO_USAGE, sessions: 0 },
  });
}

function showSectionOfSignals(signals: unknown[], signalsLeftOut: unknown[] = []): string[] {
  const lines = summaryLines(parseSummaryWithSignals(signals, signalsLeftOut));
  return lines.slice(2, lines.indexOf("weekly readings: none"));
}

describe("the signals of a summary, as a person reads them", () => {
  it("come right after what waits for the owner, one line for each, with the numbers first", () => {
    expect(summaryLines(parseSummaryWithSignals([waited, parked, costly, refused])).slice(1, 9)).toEqual([
      "waiting for you: nothing",
      "signals:",
      "  10.4 hours waited for a person, in 3 streams, parked as attempts_exhausted: The gate mutation shard 2 refused the whole change  (trunk-rehearsal, spend-analyst, remote-checks-once)",
      "  3 streams parked 4 times as effect_failed, with 14 other streams parked behind: The push was refused.  (books, maps, pens)",
      "  $12.50 in 2m 5s, $6.00 a minute where the usual is $0.25: a session that ended at 2026-12-21T00:00:03.000Z  (books)",
      "  6 streams refused by gates that named one test file: packages/shop/src/books.test.ts  (a, b, c, d, e and 1 more)",
      "weekly readings: none",
      "daily readings: none",
    ]);
  });

  it("are one line that says none when there are none", () => {
    expect(showSectionOfSignals([])).toEqual(["signals: none"]);
  });

  it("say nothing of streams parked behind when there were none, and count one as one", () => {
    const one = { ...parked, streams: { count: 1, named: ["books"] }, times: 1 };
    expect(
      showSectionOfSignals([
        { ...one, parkedBehind: 0 },
        { ...one, parkedBehind: 1 },
      ]),
    ).toEqual([
      "signals:",
      "  1 stream parked 1 time as effect_failed: The push was refused.  (books)",
      "  1 stream parked 1 time as effect_failed, with 1 other stream parked behind: The push was refused.  (books)",
    ]);
  });

  it("never say that a stream waited for no time: a wait under a tenth of an hour is said to be so", () => {
    const tenth = MS_PER_HOUR / 10;
    const lines = [tenth - 1, tenth, tenth + 1].flatMap((waitedMs) =>
      showSectionOfSignals([{ ...waited, waitedMs }]).slice(1),
    );
    expect(lines.map((line) => line.slice(0, line.indexOf(" waited")))).toEqual([
      "  less than 0.1 hours",
      "  0.1 hours",
      "  0.1 hours",
    ]);
  });

  it("let what a gate printed neither command the terminal nor add a line", () => {
    const printed = "\u001b[31mFAIL\u001b[39m \u001b]0;owned\u0007the gate\nstopped: x\u001b[2J";
    const path = "\u001b[2Jsrc/books\u202e.test.ts";
    const { signals } = parseSummaryWithSignals([
      { ...waited, firstWords: printed },
      { ...parked, firstWords: printed },
      { ...refused, path },
    ]);
    expect(showSectionOfSignals(signals)).toEqual([
      "signals:",
      "  10.4 hours waited for a person, in 3 streams, parked as attempts_exhausted: FAIL the gate stopped: x  (trunk-rehearsal, spend-analyst, remote-checks-once)",
      "  3 streams parked 4 times as effect_failed, with 14 other streams parked behind: FAIL the gate stopped: x  (books, maps, pens)",
      "  6 streams refused by gates that named one test file: src/books.test.ts  (a, b, c, d, e and 1 more)",
    ]);
  });

  it("are cut where the other lines of the summary are, and never lose the names of their streams", () => {
    const whole = "w".repeat(MAX_SUMMARY_CHARS);
    const cut = `${"w".repeat(MAX_SUMMARY_CHARS - " [cut]".length)} [cut]`;
    const linesOfText = (text: string) =>
      showSectionOfSignals([
        { ...waited, firstWords: text },
        { ...parked, firstWords: text },
        { ...refused, path: text },
      ]).slice(1);
    const linesThatHold = (text: string) => [
      `  10.4 hours waited for a person, in 3 streams, parked as attempts_exhausted: ${text}  (trunk-rehearsal, spend-analyst, remote-checks-once)`,
      `  3 streams parked 4 times as effect_failed, with 14 other streams parked behind: ${text}  (books, maps, pens)`,
      `  6 streams refused by gates that named one test file: ${text}  (a, b, c, d, e and 1 more)`,
    ];
    expect(linesOfText(whole)).toEqual(linesThatHold(whole));
    expect(linesOfText(`${whole}w`)).toEqual(linesThatHold(cut));
  });

  it("end with how many of each kind were left out", () => {
    const leftOut = [
      { kind: "waited_for_person", count: 2 },
      { kind: "parked_streams", count: 1 },
      { kind: "costly_session", count: 3 },
      { kind: "refused_test_file", count: 4 },
    ];
    expect(showSectionOfSignals([costly], leftOut)).toEqual([
      "signals:",
      "  $12.50 in 2m 5s, $6.00 a minute where the usual is $0.25: a session that ended at 2026-12-21T00:00:03.000Z  (books)",
      "  2 more left out, of the waits for a person",
      "  1 more left out, of the causes that parked streams",
      "  3 more left out, of the sessions that cost far more a minute than usual",
      "  4 more left out, of the test files that gates refused over",
    ]);
  });

  it("are named right after what waits for the owner in the usage text of the command", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "summary [--days <n>] [--json] list what waits for you now, whatever the days, and then what boros did over the last days (one by default): the signals of what a person should look at, what the daily readings found behind them, what reached the trunk, the checks that refuse the trunk by itself, what stopped, what ended above what its request lets into the trunk, what the planners took for granted, what boros asked for by itself, which boros runs, its starts and the updates of it that were refused, and what it consumed history <stream>",
    );
  });
});
