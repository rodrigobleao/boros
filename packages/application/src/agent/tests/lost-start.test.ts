import { MAX_LOST_OUTPUT_END_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { cutTroubleToOneLine, MAX_TROUBLE_CHARS } from "../../log/troubles.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
} from "../../testing/printed-keys.ts";
import {
  describeLossInFolder,
  describeLostStartInFull,
  type LostStartKeptByJob,
  takeLostStartFromJob,
} from "../lost-start.ts";

const LAST_ALIVE = "2026-12-24T10:57:02.250Z";
const life = { lastAliveAtMs: Date.parse(LAST_ALIVE), ranForMs: 3_422_250 };
const exited: LostStartKeptByJob = { ending: { kind: "exit_code", exitCode: 7 }, ...life };

const take = (lost: Partial<LostStartKeptByJob>, isCutAtStart = false) =>
  takeLostStartFromJob({ ...exited, ...lost }, isCutAtStart);

describe("a lost start, as its job keeps it, taken for the log", () => {
  it("holds how it ended, its life and what it printed", () => {
    expect(take({ outputEnd: "half way\n" })).toEqual({
      ending: { kind: "exit_code", exitCode: 7 },
      lastAliveAt: life.lastAliveAtMs,
      ranForMs: 3_422_250,
      outputEnd: "half way\n",
    });
  });

  it.each([
    ["is not known", {}],
    ["is nothing", { lastAliveAtMs: 0, ranForMs: 0, outputEnd: "" }],
  ])("leaves out what %s, which the log does not take", (_, facts) => {
    const taken = takeLostStartFromJob({ ending: { kind: "ended_by_boros" }, ...facts }, false);
    expect(Object.entries(taken)).toEqual([["ending", { kind: "ended_by_boros" }]]);
  });

  it("holds a life of one millisecond", () => {
    expect(take({ lastAliveAtMs: 1, ranForMs: 1 })).toMatchObject({ lastAliveAt: 1, ranForMs: 1 });
  });

  it("is told as not known when what ended it is no signal that the log takes", () => {
    expect(take({ ending: { kind: "signal", signal: "null" } }).ending).toEqual({ kind: "not_known" });
    expect(take({ ending: { kind: "signal", signal: "SIGTERM" } }).ending).toEqual({
      kind: "signal",
      signal: "SIGTERM",
    });
  });

  it("has a mark in place of a line that holds a key", () => {
    expect(take({ outputEnd: TEXT_WITH_KEY }).outputEnd).toBe(TEXT_WITH_MARK);
  });

  it.each([1, 9, PRINTED_KEY.length - 9])(
    "holds nothing of a key that lost its first %i characters where the output was cut",
    (lostChars) => {
      const outputEnd = `${PRINTED_KEY.slice(lostChars)} was refused\nthe last line`;
      expect(take({ outputEnd }, true).outputEnd).toBe(" was refused\nthe last line");
    },
  );

  it("keeps its first word when the output was not cut", () => {
    expect(take({ outputEnd: "Refused by the vendor" }).outputEnd).toBe("Refused by the vendor");
  });

  it("holds the end of what it printed when the marks of its keys made it longer than the log takes", () => {
    const last = "the last line";
    const taken = take({ outputEnd: `${"x".repeat(MAX_LOST_OUTPUT_END_CHARS)}${last}` }).outputEnd ?? "";
    expect(taken).toHaveLength(MAX_LOST_OUTPUT_END_CHARS);
    expect(taken.endsWith(`x${last}`)).toBe(true);
  });
});

const WHAT = "The run run-1 of the stream books was lost without a report";
const FACTS = `${WHAT}: its process ended with the exit code 7, last alive at ${LAST_ALIVE}, had run for 57m 2s. Its folder is /runs/books/run-1.`;
const HEADING = " The end of what it printed: ";

const loss = (lost: Partial<LostStartKeptByJob>, folder = "/runs/books/run-1") =>
  describeLossInFolder(WHAT, folder, take(lost)).withWhatItPrinted;

describe("the words for a loss", () => {
  it.each([
    [{ kind: "exit_code", exitCode: 0 }, "its process ended with the exit code 0"],
    [{ kind: "signal", signal: "SIGKILL" }, "its process was ended by the signal SIGKILL"],
    [{ kind: "ended_by_boros" }, "boros ended its process"],
    [{ kind: "not_known" }, "boros does not know how its process ended"],
  ] as const)("say how its process ended, and only what is known: %j", (ending, words) => {
    const lost = takeLostStartFromJob({ ending }, false);
    const said = `${WHAT}: ${words}. Its folder is /runs.`;
    expect(describeLossInFolder(WHAT, "/runs", lost)).toEqual({ howItEnded: said, withWhatItPrinted: said });
    expect(describeLostStartInFull(lost)).toBe(words);
  });

  it.each([
    [999, "less than 1s"],
    [1_000, "1s"],
  ])("never say that it ran for no time: %i ms", (ranForMs, words) => {
    const lost = takeLostStartFromJob({ ending: { kind: "ended_by_boros" }, ranForMs }, false);
    expect(describeLostStartInFull(lost)).toBe(`boros ended its process, had run for ${words}`);
  });

  it("put what it printed last, on the one line, as text that cannot command a terminal", () => {
    const outputEnd = "one\n\u001b[31mtwo\u001b[0m\r\n\tthree\n";
    expect(loss({ outputEnd })).toBe(`${FACTS}${HEADING}one two three`);
    expect(describeLostStartInFull(take({ outputEnd }))).toBe(
      `its process ended with the exit code 7, last alive at ${LAST_ALIVE}, had run for 57m 2s, the end of what it printed: one two three`,
    );
    expect(loss({ outputEnd: "\n\u001b[0m \n" })).toBe(FACTS);
  });

  it("leave out what it printed when only how it ended is asked for", () => {
    const lost = take({ outputEnd: "half way" });
    expect(describeLossInFolder(WHAT, "/runs/books/run-1", lost).howItEnded).toBe(FACTS);
  });

  it("name only the folder when no loss is kept", () => {
    const said = `${WHAT}. Its folder is /runs.`;
    const words = describeLossInFolder(WHAT, "/runs", undefined);
    expect(words).toEqual({ howItEnded: said, withWhatItPrinted: said });
  });

  it("fill the one line of a trouble with the end of what it printed, and cut no fact away", () => {
    const words = loss({ outputEnd: `${"y".repeat(MAX_TROUBLE_CHARS)}the end` });
    expect(words).toHaveLength(MAX_TROUBLE_CHARS);
    expect(words.startsWith(`${FACTS}${HEADING}y`)).toBe(true);
    expect(words.endsWith("ythe end")).toBe(true);
    expect(cutTroubleToOneLine(words)).toBe(words);
  });

  it("show no more than the facts when these leave no room, and one character when they leave room for one", () => {
    const withoutFolder = loss({}, "").length + HEADING.length;
    const full = `/${"f".repeat(MAX_TROUBLE_CHARS - withoutFolder - 1)}`;
    expect(loss({ outputEnd: "the end" }, full)).toBe(loss({}, full));
    expect(loss({ outputEnd: "the end" }, full.slice(1))).toBe(`${loss({}, full.slice(1))}${HEADING}d`);
  });

  it("hold no part of a key wherever the line is cut", () => {
    for (const filler of [0, 300, 600, 640, 660, 680, 700]) {
      const words = loss({ outputEnd: `${TEXT_WITH_KEY}\n${"z".repeat(filler)}` });
      expect(holdsPartOfPrintedKey(words)).toBe(false);
    }
    expect(loss({ outputEnd: TEXT_WITH_KEY })).toContain(MARK_OF_PRINTED_KEY);
  });
});
