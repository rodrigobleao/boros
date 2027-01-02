import { summaryOver, WorkSummarySchema } from "@boros/application";
import { finding, parkedStream, projectToRead, TEST_PROJECT } from "@boros/application/testing";
import { MAX_SUMMARY_CHARS, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

const window = { since: Date.UTC(2026, 11, 21), until: Date.UTC(2026, 11, 28) };
const days = { since: Date.UTC(2026, 11, 26, 7), until: Date.UTC(2026, 11, 27, 7) };
const DAYS_SHOWN = "2026-12-26T07:00:00.000Z to 2026-12-27T07:00:00.000Z";

const parked = {
  kind: "parked_streams",
  streams: { count: 2, named: ["books", "maps"] },
  reason: "effect_failed",
  firstWords: "The disk of the machine is full.",
  times: 3,
  parkedBehind: 0,
};
const refused = {
  kind: "refused_test_file",
  streams: { count: 6, named: ["a", "b", "c", "d", "e"] },
  path: "packages/shop/src/books.test.ts",
};

const recorded = (told: object = {}) => finding({ streams: ["books", "maps"], signals: [parked], ...told });
const readingWith = (told: object = {}) => ({
  kind: "read",
  ...days,
  known: 1,
  signals: [parked],
  findings: [],
  unexplained: [],
  ...told,
});

function showSectionOfReadings(readings: unknown[]): string[] {
  const summary = WorkSummarySchema.parse({
    window,
    merged: [],
    stopped: [],
    aboveAutonomy: [],
    assumptions: [],
    checksThatChangedTheirMind: [],
    readings,
    consumed: { usage: NO_USAGE, sessions: 0 },
  });
  const lines = summaryLines(summary);
  expect(lines[1]).toBe("waiting for you: nothing");
  expect(lines.slice(2, 4)).toEqual(["signals: none", "weekly readings: none"]);
  return lines.slice(4, lines.indexOf("reached the trunk: nothing"));
}

const showFinding = (told: object = {}) =>
  showSectionOfReadings([readingWith({ findings: [recorded(told)] })]).slice(2);

describe("the daily readings of a summary, as a person reads them", () => {
  it("come right after the signals, each with its days and its counts, and its findings under it", () => {
    const readings = [
      readingWith({ signals: [parked, refused], findings: [recorded()], unexplained: [refused] }),
      readingWith({ known: 0, findings: [recorded(), recorded({ cause: "The backups are never erased." })] }),
    ];
    expect(showSectionOfReadings(readings)).toEqual([
      "daily readings:",
      `  ${DAYS_SHOWN}  2 new signals, 1 known, 1 finding`,
      "    - cause, certain, outside the project and boros: Old workspaces filled the disk.  (books, maps)",
      "      what happened: A stream was parked.",
      "      quote: The disk of the machine is full.",
      "      proposal, a small change: The disk has room.",
      "      number that should move: times of S1, to 0",
      "      why it may be wrong: Nobody measured the disk.",
      "    - not explained: 6 streams refused by gates that named one test file: packages/shop/src/books.test.ts  (a, b, c, d, e and 1 more)",
      `  ${DAYS_SHOWN}  1 new signal, 0 known, 2 findings`,
      "    - cause, certain, outside the project and boros: Old workspaces filled the disk.  (books, maps)",
      "      what happened: A stream was parked.",
      "      quote: The disk of the machine is full.",
      "      proposal, a small change: The disk has room.",
      "      number that should move: times of S1, to 0",
      "      why it may be wrong: Nobody measured the disk.",
      "    - cause, certain, outside the project and boros: The backups are never erased.  (books, maps)",
      "      what happened: A stream was parked.",
      "      quote: The disk of the machine is full.",
      "      proposal, a small change: The disk has room.",
      "      number that should move: times of S1, to 0",
      "      why it may be wrong: Nobody measured the disk.",
    ]);
  });

  it("are one line that says none when there are none", () => {
    expect(showSectionOfReadings([])).toEqual(["daily readings: none"]);
  });

  it("are one line each when they were quiet, which says that no agent was asked", () => {
    expect(showSectionOfReadings([{ kind: "quiet", ...days, known: 3 }])).toEqual([
      "daily readings:",
      `  ${DAYS_SHOWN}  0 new signals, 3 known, 0 findings: no agent was asked`,
    ]);
  });

  it.each([
    ["certain", "request", "certain, in the request"],
    ["guess", "request", "a guess, in the request"],
    ["guess", "plan", "a guess, in the plan"],
    ["guess", "project_code", "a guess, in the code of the project"],
    ["guess", "boros", "a guess, in boros"],
    ["guess", "outside", "a guess, outside the project and boros"],
  ])("say of a cause that is %s and of %s that it is so", (certainty, belongsTo, words) => {
    expect(showFinding({ certainty, belongsTo })[0]).toBe(
      `    - cause, ${words}: Old workspaces filled the disk.  (books, maps)`,
    );
  });

  it.each([
    [
      "the stream that mends it",
      { mended: { kind: "stream", stream: "pens" }, proposal: undefined },
      ["      mended already by the stream pens"],
    ],
    [
      "the commit that mends it",
      { mended: { kind: "commit", commit: "4a413ffebaf12448ba2b2a5d6029a2c3027d9d5a" }, proposal: undefined },
      ["      mended already by the commit 4a413ffebaf12448ba2b2a5d6029a2c3027d9d5a"],
    ],
    [
      "the change that is proposed",
      { proposal: { change: "Workspaces are erased.", size: "large", number: "hours waited, to 0" } },
      [
        "      proposal, a large change: Workspaces are erased.",
        "      number that should move: hours waited, to 0",
      ],
    ],
    [
      "that there is neither a mend nor a proposal",
      { proposal: undefined },
      ["      nothing mends it yet, and nothing is proposed"],
    ],
  ])("say of a finding %s", (_what, told, lines) => {
    expect(showFinding(told)).toEqual([
      "    - cause, certain, outside the project and boros: Old workspaces filled the disk.  (books, maps)",
      "      what happened: A stream was parked.",
      "      quote: The disk of the machine is full.",
      ...lines,
      "      why it may be wrong: Nobody measured the disk.",
    ]);
  });

  const findingsThatSay = (text: string) => [
    recorded({
      cause: text,
      happened: text,
      quote: text,
      proposal: { change: text, size: "small", number: text },
      mayBeWrong: text,
    }),
    recorded({ mended: { kind: "commit", commit: text }, proposal: undefined }),
  ];
  const linesThatHold = (text: string) => [
    `    - cause, certain, outside the project and boros: ${text}  (books, maps)`,
    `      what happened: ${text}`,
    `      quote: ${text}`,
    `      proposal, a small change: ${text}`,
    `      number that should move: ${text}`,
    `      why it may be wrong: ${text}`,
    "    - cause, certain, outside the project and boros: Old workspaces filled the disk.  (books, maps)",
    "      what happened: A stream was parked.",
    "      quote: The disk of the machine is full.",
    `      mended already by the commit ${text}`,
    "      why it may be wrong: Nobody measured the disk.",
    `    - not explained: 2 streams parked 3 times as effect_failed: ${text}  (books, maps)`,
  ];
  const showReadingThatSays = (text: string) =>
    showSectionOfReadings([
      readingWith({ findings: findingsThatSay(text), unexplained: [{ ...parked, firstWords: text }] }),
    ]).slice(2);

  it("let no text of an agent or of the log command the terminal or add a line", () => {
    const printed = "\u001b[31mFAIL\u001b[39m \u001b]0;owned\u0007the gate\nstopped: x\u001b[2J\u202e";
    expect(showReadingThatSays(printed)).toEqual(linesThatHold("FAIL the gate stopped: x"));
  });

  it("cut each text where the other lines of the summary are cut", () => {
    const whole = "w".repeat(MAX_SUMMARY_CHARS);
    const cut = `${"w".repeat(MAX_SUMMARY_CHARS - " [cut]".length)} [cut]`;
    expect(showReadingThatSays(whole)).toEqual(linesThatHold(whole));
    expect(showReadingThatSays(`${whole}w`)).toEqual(linesThatHold(cut));
  });

  it("show what a reading that was taken recorded, in the summary of that day", async () => {
    const { app, read } = await projectToRead([parkedStream("books")], [finding()]);
    expect(await read()).toEqual({ problems: [] });
    const lines = summaryLines(await summaryOver(app, TEST_PROJECT, 1));
    const start = lines.indexOf("daily readings:");
    expect(lines.slice(start + 1, start + 3)).toEqual([
      `  ${DAYS_SHOWN}  1 new signal, 0 known, 1 finding`,
      "    - cause, certain, outside the project and boros: Old workspaces filled the disk.  (books)",
    ]);
  });
});
