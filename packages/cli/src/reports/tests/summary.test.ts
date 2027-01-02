import { WorkSummarySchema } from "@boros/application";
import { MAX_SUMMARY_CHARS, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

const COMMIT = "a".repeat(40);
const HEAD = "b".repeat(40);

const usage = {
  inputTokens: 1_000,
  cacheWriteTokens: 200,
  cacheReadTokens: 300,
  outputTokens: 1_500,
  costMicroUsd: 2_500_000,
  durationMs: 0,
  turns: 0,
};

const window = { since: Date.UTC(2026, 11, 21), until: Date.UTC(2026, 11, 22) };

const refusedUpdate = {
  kind: "updateRefused",
  running: COMMIT,
  tried: HEAD,
  at: window.since + 3_000,
};

describe("a summary, as a person reads it", () => {
  it("lists every section, word for word", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [{ stream: "books", intent: "Add books", commit: COMMIT, at: window.since + 1 }],
      stopped: [
        { stream: "search", reason: "conflict", detail: "model.txt did not merge", at: window.since + 2 },
      ],
      aboveAutonomy: [
        { stream: "pay", intent: "Take payments", head: HEAD, tier: "T3", detail: "touches money", at: 3 },
      ],
      assumptions: [
        { stream: "books", intent: "Add books", assumptions: ["one author per book", "no ISBN"], at: 4 },
      ],
      proposed: [
        {
          stream: "improve-tests",
          intent: "Make the tests pass. They fail.",
          evidence: ["gate: tests refused work 2 times, in search", "\u001b[31mparked: search, conflict."],
          status: "parked",
          reason: "needs_authorization",
          at: 5,
        },
        { stream: "improve-lint", evidence: [], status: "running", at: 6 },
      ],
      checksThatChangedTheirMind: [{ gate: "tests", times: 2, streams: ["books", "search"] }],
      looks: { runs: 2, askedForWork: 1, usage: { ...usage, durationMs: 65_000 } },
      installation: {
        running: { kind: "started", version: "0.5.0", commit: COMMIT, at: window.since + 2_000 },
        starts: [
          { kind: "started", version: "0.4.9", at: window.since + 1_000 },
          { kind: "started", version: "0.5.0", commit: COMMIT, at: window.since + 2_000 },
        ],
        refusedUpdates: [
          {
            ...refusedUpdate,
            stage: "take",
            said: "\u001b[31mfatal\u001b[39m: no\tremote\r\n\nexit code 128",
          },
          { ...refusedUpdate, stage: "install", said: "" },
          { ...refusedUpdate, stage: "doctor", said: "git is missing" },
        ],
      },
      consumed: { usage, sessions: 3 },
    });
    expect(summaryLines(found)).toEqual([
      "summary of 2026-12-21T00:00:00.000Z to 2026-12-22T00:00:00.000Z",
      "waiting for you: nothing",
      "signals: none",
      "weekly readings: none",
      "daily readings: none",
      "reached the trunk:",
      "  books (Add books)  commit aaaaaaaaaa, trunk not read after it",
      "stopped:",
      "  search  conflict: model.txt did not merge",
      "ended above what its request lets into the trunk:",
      "  pay (Take payments)  head bbbbbbbbbb, tier T3: touches money",
      `    to let it in: boros authorize pay --commit ${HEAD}`,
      "divided into streams of their own, which is no failure: nothing",
      "taken for granted by the planners:",
      "  books (Add books)",
      "    - one author per book",
      "    - no ISBN",
      "asked by boros itself, and what each request rests on:",
      "  improve-tests (Make the tests pass.)  parked, needs_authorization",
      "    - gate: tests refused work 2 times, in search",
      "    - parked: search, conflict.",
      "  improve-lint  running",
      "checks that refused and then passed when asked again:",
      "  tests  2 times, in books, search",
      "boros that runs: 0.5.0, commit aaaaaaaaaa, since 2026-12-21T00:00:02.000Z",
      "starts of boros:",
      "  2026-12-21T00:00:01.000Z  0.4.9, commit unknown",
      "  2026-12-21T00:00:02.000Z  0.5.0, commit aaaaaaaaaa",
      "updates of boros that were refused:",
      "  2026-12-21T00:00:03.000Z  commit bbbbbbbbbb could not be taken into a copy of the code, and aaaaaaaaaa went on running. The last it said:",
      "    fatal: no remote",
      "    exit code 128",
      "  2026-12-21T00:00:03.000Z  commit bbbbbbbbbb could not be installed, and aaaaaaaaaa went on running. It said nothing.",
      "  2026-12-21T00:00:03.000Z  commit bbbbbbbbbb was refused by its doctor, and aaaaaaaaaa went on running. The last it said:",
      "    git is missing",
      "looks: 2 looks at the evidence, 1 of them asked for work: 3.0k tokens, $2.50, 1m 5s",
      "consumed: 3.0k tokens, $2.50, in 3 sessions",
    ]);
  });

  function summaryLineOfStoppedStream(gatePrinted?: string) {
    const found = WorkSummarySchema.parse({
      window,
      merged: [],
      stopped: [
        {
          stream: "broken",
          intent: "Break the shop",
          reason: "attempts_exhausted",
          detail: "The gate tests failed.",
          gatePrinted,
          at: window.since + 2,
        },
      ],
      aboveAutonomy: [],
      assumptions: [],
      proposed: [],
      checksThatChangedTheirMind: [],
      consumed: { usage, sessions: 1 },
    });
    return summaryLines(found)[7];
  }

  it("says on one line why a stream stopped, when what its gate printed spans several", () => {
    expect(
      summaryLineOfStoppedStream("\n\u001b[31mFAIL\u001b[39m a.test.ts\n  expected 2\nexit code 1"),
    ).toBe(
      "  broken (Break the shop)  attempts_exhausted: The gate tests failed. It reported: FAIL a.test.ts expected 2 exit code 1",
    );
  });

  it("says of a stream that stopped only its detail when the summary holds nothing that a gate printed", () => {
    expect(summaryLineOfStoppedStream()).toBe(
      "  broken (Break the shop)  attempts_exhausted: The gate tests failed.",
    );
  });

  it("holds why a stream stopped to as much as an event may say, however much its gate printed", () => {
    const told = "The gate tests failed. It reported: ";
    const room = MAX_SUMMARY_CHARS - told.length - " [cut]".length;
    expect(summaryLineOfStoppedStream("w".repeat(2_000))).toBe(
      `  broken (Break the shop)  attempts_exhausted: ${told}${"w".repeat(room)} [cut]`,
    );
  });

  it("lets the name of the gate that the trunk was red for neither command the terminal nor add a line", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [
        {
          stream: "books",
          commit: COMMIT,
          trunk: { kind: "red", gate: "verify\u001b[2J one\nstopped: x\u0007", detail: "no" },
          at: window.since + 1,
        },
      ],
      stopped: [],
      aboveAutonomy: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { usage, sessions: 0 },
    });
    expect(summaryLines(found).slice(5, 8)).toEqual([
      "reached the trunk:",
      "  books  commit aaaaaaaaaa, trunk red after it, gate verify one stopped: x",
      "stopped: nothing",
    ]);
  });

  it("says of a stream that reached the trunk and changed nothing that the request already held", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [
        { stream: "books", intent: "Add books", commit: COMMIT, changedNothing: true, at: window.since + 1 },
        { stream: "maps", commit: COMMIT, at: window.since + 2 },
      ],
      stopped: [],
      aboveAutonomy: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { usage, sessions: 0 },
    });
    expect(summaryLines(found).slice(5, 8)).toEqual([
      "reached the trunk:",
      "  books (Add books)  commit aaaaaaaaaa, trunk not read after it: the request already held, nothing was changed",
      "  maps  commit aaaaaaaaaa, trunk not read after it",
    ]);
  });

  it("says of each entry how the trunk read after it, red with the gate that refused it", () => {
    const entry = (stream: string, trunk: unknown, instant: number) => ({
      stream,
      commit: COMMIT,
      trunk,
      at: instant,
    });
    const found = WorkSummarySchema.parse({
      window,
      merged: [
        entry("books", { kind: "red", gate: "verify", detail: "2 tests failed" }, window.since + 1),
        entry("maps", { kind: "green" }, window.since + 2),
        entry("pay", { kind: "unread" }, window.since + 3),
      ],
      stopped: [],
      aboveAutonomy: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { usage, sessions: 0 },
    });
    expect(summaryLines(found).slice(5, 9)).toEqual([
      "reached the trunk:",
      "  books  commit aaaaaaaaaa, trunk red after it, gate verify",
      "  maps  commit aaaaaaaaaa, trunk green after it",
      "  pay  commit aaaaaaaaaa, trunk not read after it",
    ]);
    expect(found.merged[0]?.trunk).toEqual({ kind: "red", gate: "verify", detail: "2 tests failed" });
  });

  it("shows of what was asked its first sentence, or as much of it as a line holds", () => {
    const eighty = "A request of exactly eighty characters, written with no full stop to end it at!!";
    const asked = (intent: string) =>
      summaryLines(
        WorkSummarySchema.parse({
          window,
          merged: [{ stream: "books", intent, commit: COMMIT, at: window.since + 1 }],
          stopped: [],
          aboveAutonomy: [{ stream: "pay", detail: "touches money", at: 3 }],
          assumptions: [],
          checksThatChangedTheirMind: [],
          consumed: { usage, sessions: 0 },
        }),
      );
    expect(eighty).toHaveLength(80);
    expect(asked("Sell books in the shop. A page lists them. Nothing else.")[6]).toBe(
      "  books (Sell books in the shop.)  commit aaaaaaaaaa, trunk not read after it",
    );
    expect(asked(eighty)[6]).toBe(`  books (${eighty})  commit aaaaaaaaaa, trunk not read after it`);
    expect(asked(`${eighty}x and more words after it`)[6]).toBe(
      `  books (${eighty}...)  commit aaaaaaaaaa, trunk not read after it`,
    );
    expect(asked("  Version 1.5 of the page, then the rest. More.  ")[6]).toBe(
      "  books (Version 1.5 of the page, then the rest.)  commit aaaaaaaaaa, trunk not read after it",
    );
    // What was asked with a title, as in an issue, is shown by its title.
    expect(asked("Sell books\n\nA model for a book. A page that lists them.")[6]).toBe(
      "  books (Sell books)  commit aaaaaaaaaa, trunk not read after it",
    );
    expect(asked("\nSell books\r\nA model for a book.")[6]).toBe(
      "  books (Sell books)  commit aaaaaaaaaa, trunk not read after it",
    );
    // A change that was never assessed has no commit and no tier to show, and is let in as whatever its stream keeps.
    expect(asked("Sell books.")).toContain("  pay  head none, tier none: touches money");
    expect(asked("Sell books.")).toContain("    to let it in: boros authorize pay");
  });

  it("says in one line that a section has nothing in it", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [],
      stopped: [],
      aboveAutonomy: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { usage: NO_USAGE, sessions: 0 },
    });
    expect(summaryLines(found)).toEqual([
      "summary of 2026-12-21T00:00:00.000Z to 2026-12-22T00:00:00.000Z",
      "waiting for you: nothing",
      "signals: none",
      "weekly readings: none",
      "daily readings: none",
      "reached the trunk: nothing",
      "stopped: nothing",
      "ended above what its request lets into the trunk: nothing",
      "divided into streams of their own, which is no failure: nothing",
      "taken for granted by the planners: nothing",
      "asked by boros itself, and what each request rests on: nothing",
      "checks that refused and then passed when asked again: none",
      "boros that runs: no start is recorded",
      "starts of boros: none",
      "updates of boros that were refused: none",
      "looks: 0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
      "consumed: 0 tokens, $0.00, in 0 sessions",
    ]);
  });
});
