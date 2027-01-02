import { MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MOST_STREAMS_HARMED } from "../../reports/issue-answer.ts";
import { issuesUnderReading, pointShown, workLeft, worthDoing } from "../../testing/readings-of-issues.ts";

const MADE_KEY = `ghp_${"a1B2".repeat(9)}`;
const seenIn = (streams: readonly object[]) =>
  worthDoing({ trouble: { kind: "seen", streams, where: "So." } });

const ONE_PART = [{ title: "Maps", trueWhenDone: "Maps are sold." }];

describe("an answer that is not in the form asked", () => {
  it.each<[string, unknown, string]>([
    ["another kind", { kind: "ignored" }, "answer.kind"],
    ["one part alone", { kind: "too_large", parts: ONE_PART, left: workLeft() }, "answer.parts"],
    [
      "one choice alone",
      { kind: "needs_decision", question: "Which?", choices: ["Books"], wouldChoose: "Books" },
      "answer.choices",
    ],
    ["an empty sentence", { kind: "same_as", issue: 2, adds: " " }, "answer.adds"],
    ["an issue with no number", { kind: "same_as", issue: 0 }, "answer.issue"],
    ["half an issue", { kind: "same_as", issue: 1.5 }, "answer.issue"],
    [
      "a request that is too long beside an empty sentence",
      worthDoing({ request: "x".repeat(MAX_OWN_REQUEST_CHARS + 1), worth: " " }),
      "answer.worth",
    ],
    ["no request", worthDoing({ request: " " }), "answer.request"],
    [
      "a trouble that harmed no stream",
      worthDoing({ trouble: { kind: "seen", streams: [], where: "So." } }),
      "answer.trouble.streams",
    ],
    [
      "a trouble that only says how many times",
      worthDoing({ trouble: { kind: "seen", times: 2, where: "So." } }),
      "answer.trouble.streams",
    ],
    ...[0, 1.5].map((event): [string, unknown, string] => [
      `an event with the number ${event}`,
      worthDoing({ trouble: { kind: "seen", streams: [{ stream: "books", event }], where: "So." } }),
      "answer.trouble.streams.0.event",
    ]),
    ...[MADE_KEY, "books and maps", "x".repeat(65)].map((stream): [string, unknown, string] => [
      `a stream named ${stream.slice(0, 14)}`,
      seenIn([{ stream, event: 2 }]),
      "answer.trouble.streams.0.stream",
    ]),
    [
      "more streams harmed than an answer may name",
      seenIn(Array.from({ length: MOST_STREAMS_HARMED + 1 }, () => ({ stream: "books", event: 2 }))),
      "answer.trouble.streams",
    ],
    [
      "a key as a stream that the work left names",
      {
        kind: "too_large",
        parts: [...ONE_PART, ...ONE_PART],
        left: workLeft({
          trouble: { kind: "seen", streams: [{ stream: MADE_KEY, event: 2 }], where: "So." },
        }),
      },
      "answer.left.trouble.streams.0.stream",
    ],
    [
      "too large, with nothing said of the work",
      { kind: "too_large", parts: [...ONE_PART, ...ONE_PART] },
      "answer.left",
    ],
    [
      "partly done, with nothing said of the work that is left",
      { kind: "partly_done", commit: "main", points: [pointShown()], missing: ["Maps."] },
      "answer.left",
    ],
    [
      "nothing missing",
      { kind: "partly_done", commit: "main", points: [pointShown()], missing: [], left: workLeft() },
      "answer.missing",
    ],
    [
      "nothing there",
      { kind: "partly_done", commit: "main", points: [], missing: ["Maps."], left: workLeft() },
      "answer.points",
    ],
  ])("drops alone an answer that is not in the form asked: %s", async (_what, answer, field) => {
    const { read, answerWith, answerOf } = issuesUnderReading({ issues: 2 });
    answerWith({ 1: answer, 2: { kind: "same_as", issue: 1 } });
    await read();
    expect((await answerOf(2))?.answer).toMatchObject({ kind: "same_as" });
    const first = (await answerOf(1))?.answer;
    expect(first?.kind).toBe("not_known");
    expect(JSON.stringify(first)).not.toContain(MADE_KEY);
    expect(JSON.stringify(first)).toContain(`it is not in the form asked. What was wrong: ${field} (`);
  });
});

describe("two issues that each say that the other has to come first", () => {
  it("are both told, and not once one of them is closed or says otherwise", async () => {
    const { answerWith, read, clock, openIssues, project } = issuesUnderReading({ issues: 5 });
    answerWith({
      1: worthDoing({ comesAfter: [2, 5] }),
      2: worthDoing({ comesAfter: [1] }),
      3: { kind: "same_as", issue: 1 },
      4: worthDoing({ comesAfter: [1] }),
      5: worthDoing(),
    });
    const both = "The issues #1 and #2 each say that the other has to come first.";
    expect(await read()).toEqual({ problems: [both] });

    openIssues.change(project, 4, { title: "Sell maps" });
    clock.advance(1);
    expect(await read()).toEqual({ problems: [both] });

    openIssues.close(project, 2);
    openIssues.change(project, 4, { title: "Sell pens" });
    clock.advance(1);
    expect(await read()).toEqual({ problems: [] });
  });
});
