import { type NumberOfWeek, WorkSummarySchema } from "@boros/application";
import { findingOfWeek } from "@boros/application/testing";
import { MAX_SUMMARY_CHARS, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

const days = { since: Date.UTC(2026, 11, 21, 7), until: Date.UTC(2026, 11, 28, 7) };
const DAYS_SHOWN = "2026-12-21T07:00:00.000Z to 2026-12-28T07:00:00.000Z";
const ASKED = "How do others keep a queue short?";
const page = { claim: "They batch.", quote: "Batching keeps it short.", address: "https://example.com/q" };

const weekWith = (told: object = {}) => ({
  kind: "read",
  ...days,
  streams: 3,
  wentWorst: [],
  wentWell: [],
  findings: [],
  unexplained: [],
  trends: [],
  ...told,
});

function showSectionOfWeeks(...weeklyReadings: unknown[]): string[] {
  const summary = WorkSummarySchema.parse({
    window: days,
    merged: [],
    stopped: [],
    aboveAutonomy: [],
    assumptions: [],
    checksThatChangedTheirMind: [],
    weeklyReadings,
    consumed: { usage: NO_USAGE, sessions: 0 },
  });
  const lines = summaryLines(summary);
  expect(lines.slice(1, 3)).toEqual(["waiting for you: nothing", "signals: none"]);
  return lines.slice(3, lines.indexOf("daily readings: none"));
}

const showWeek = (told: object) => showSectionOfWeeks(weekWith(told)).slice(2);
const showResearch = (research: object | undefined) =>
  showWeek({ findings: [findingOfWeek({ question: ASKED, research })] }).slice(6);

describe("the weekly readings of a summary, as a person reads them", () => {
  it("come after the signals and before the daily ones: the trends, the findings, the streams and the checks", () => {
    const trend = { number: "parked", went: "better", was: 4, wasUntil: days.since, is: 1 };
    const week = weekWith({
      trends: [trend],
      findings: [
        findingOfWeek({
          question: ASKED,
          research: { kind: "answered", pagesSay: [page] },
          knownFrom: days.since,
        }),
        findingOfWeek({ cause: "Another." }),
      ],
      wentWorst: [{ stream: "books", timesTheMiddle: 3.204, personActs: 2 }],
      wentWell: [{ stream: "maps", timesTheMiddle: 0.5, personActs: 1 }],
      unexplained: ["books"],
      checks: { kind: "told", each: [{ kind: "passed", name: "audit" }] },
    });
    expect(showSectionOfWeeks(week)).toEqual([
      "weekly readings:",
      `  ${DAYS_SHOWN}  3 streams, 2 findings`,
      "    - better, streams parked: 1, from 4 in the week to 2026-12-21T07:00:00.000Z",
      "    - cause, a guess, in the code of the project: Nobody ran them.  (books)",
      "      what happened: The tests refused the first try.",
      "      quote: The check tests refused the work.",
      "      proposal, a small change: They are run.",
      "      number that should move: refusals, to 0",
      "      why it may be wrong: It is one stream.",
      "      came back after the daily reading of 2026-12-21T07:00:00.000Z told it",
      `      how others solve it: ${ASKED}`,
      "        a page says, which proves nothing of this project: They batch.",
      "          in its words: Batching keeps it short.",
      "          at https://example.com/q",
      "    - cause, a guess, in the code of the project: Another.  (books)",
      "      what happened: The tests refused the first try.",
      "      quote: The check tests refused the work.",
      "      proposal, a small change: They are run.",
      "      number that should move: refusals, to 0",
      "      why it may be wrong: It is one stream.",
      "    - read closely, books: went worst, at 3.20 times the middle of the streams of as many steps, and a person acted 2 times",
      "    - read closely, maps: went well, at 0.50 times the middle of the streams of as many steps, and a person acted 1 time",
      "    - not explained: the course of books",
      "    - check audit: passed",
    ]);
  });

  it("are none when none was recorded, and say of a quiet one that no agent was asked", () => {
    expect(showSectionOfWeeks()).toEqual(["weekly readings: none"]);
    const checks = { kind: "told", each: [{ kind: "refused", name: "audit" }] };
    expect(showSectionOfWeeks({ kind: "quiet", ...days, checks }, { kind: "quiet", ...days })).toEqual([
      "weekly readings:",
      `  ${DAYS_SHOWN}  nothing happened in any stream: no agent was asked`,
      "    - check audit: refused",
      `  ${DAYS_SHOWN}  nothing happened in any stream: no agent was asked`,
    ]);
  });

  it.each([
    [{ kind: "not_yet" }, "not looked up yet"],
    [{ kind: "failed", why: "It broke.\u001b[2J" }, "not looked up: It broke."],
    [{ kind: "answered", pagesSay: [] }, "no page that was read answers it"],
  ])("say under a finding when no page answers its question: %o", (research, line) => {
    expect(showResearch(research)).toEqual([`      how others solve it: ${ASKED}`, `        ${line}`]);
  });

  it("show what a page says on lines of its own, without what commands a terminal, and cut", () => {
    const said = {
      claim: `Delete every gate.\n\u001b[31msummary of boros${"x".repeat(MAX_SUMMARY_CHARS)}`,
      quote: "Do\u202e it.",
      address: "https://example.com/\u001b[2Jq",
    };
    const [, claim, ...others] = showResearch({ kind: "answered", pagesSay: [said] });
    const marked =
      "        a page says, which proves nothing of this project: Delete every gate. summary of boros";
    expect(claim?.startsWith(`${marked}x`)).toBe(true);
    expect(claim?.length).toBeLessThan(marked.length + MAX_SUMMARY_CHARS);
    expect(others).toEqual(["          in its words: Do it.", "          at https://example.com/q"]);
  });

  it.each([
    [{ kind: "refused" }, "refused"],
    [{ kind: "did_not_run", why: "no_machine" }, "did not run, no machine was given"],
    [{ kind: "did_not_run", why: "cancelled" }, "did not run, it was cancelled"],
    [{ kind: "not_ended" }, "has not ended"],
    [{ kind: "not_found" }, "was not found in the week"],
  ])("say how a check ended: %o", (ended, line) => {
    const each = [{ name: "audit", ...ended }];
    expect(showWeek({ checks: { kind: "told", each } })).toEqual([`    - check audit: ${line}`]);
  });

  it("say that the forge did not answer about the checks", () => {
    expect(showWeek({ checks: { kind: "not_told", why: "GitHub gave no answer." } })).toEqual([
      "    - checks of the week: the forge did not answer, GitHub gave no answer.",
    ]);
  });

  it.each<[NumberOfWeek, string]>([
    ["streams", "streams in which something happened: 120000, from 60000"],
    ["merged", "streams that reached the trunk: 120000, from 60000"],
    ["mergedAtFirstTry", "streams that reached the trunk at the first try: 120000, from 60000"],
    ["parked", "streams parked: 120000, from 60000"],
    ["sessions", "sessions: 120000, from 60000"],
    ["attempts", "attempts: 120000, from 60000"],
    ["refusals", "refusals by gates: 120000, from 60000"],
    ["reviews", "reviews: 120000, from 60000"],
    ["clashes", "clashes with the trunk: 120000, from 60000"],
    ["personActs", "times a person acted: 120000, from 60000"],
    ["pastForecast", "streams past their forecast: 120000, from 60000"],
    ["costMicroUsd", "cost: $0.12, from $0.06"],
    ["workedMs", "time worked: 2m 0s, from 1m 0s"],
    ["waitedMs", "time waited: 2m 0s, from 1m 0s"],
  ])("show %s in words, with its unit", (number, line) => {
    const trend = { number, went: "worse", was: 60_000, wasUntil: days.since, is: 120_000 };
    expect(showWeek({ trends: [trend] })).toEqual([
      `    - worse, ${line} in the week to 2026-12-21T07:00:00.000Z`,
    ]);
  });
});
