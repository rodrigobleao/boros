import { MAX_OWN_REQUEST_CHARS, TARGET_OWN_REQUEST_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  MAX_QUOTE_OF_ISSUE_ANSWER_CHARS,
  MAX_WORDS_OF_ISSUE_ANSWER_CHARS,
} from "../../reports/issue-answer.ts";
import {
  BOOKS_FILE,
  issuesUnderReading,
  LINE_OF_TEST,
  pointShown,
  proofInTest,
  TEST_OF_BOOKS,
  tooLarge,
  workLeft,
  worthDoing,
} from "../../testing/readings-of-issues.ts";

const NO_COMMIT = "d".repeat(40);

async function readTwoIssues(answerOfFirst: (trunk: string) => unknown, suggestion?: unknown) {
  const under = issuesUnderReading({ issues: 2 });
  const { app, read, answerOf } = under;
  const second = { number: 2, answer: { kind: "same_as", issue: 1 } };
  app.world.onPropose = () => ({
    issues: [{ number: 1, answer: answerOfFirst(app.world.trunk), suggestion }, second],
  });
  const { problems } = await read();
  expect((await answerOf(2))?.answer).toEqual(second.answer);
  return { problems, first: await answerOf(1), trunk: app.world.trunk };
}

describe("what a reader says of an issue, when its proofs hold", () => {
  it.each<[string, (trunk: string) => object]>([
    ["done", (commit) => ({ kind: "done", commit, points: [pointShown(), pointShown("At a price.")] })],
    [
      "partly done",
      (commit) => ({
        kind: "partly_done",
        commit,
        points: [pointShown()],
        missing: ["No maps are sold."],
        left: workLeft(),
      }),
    ],
    ["the same as another", () => ({ kind: "same_as", issue: 2, adds: "The price of maps." })],
    [
      "out of date, by a file",
      () => ({
        kind: "out_of_date",
        changed: "Books have a price.",
        proof: { kind: "file", ...proofInTest() },
      }),
    ],
    [
      "out of date, by a commit",
      (commit) => ({
        kind: "out_of_date",
        changed: "Books have a price.",
        proof: { kind: "commit", commit },
      }),
    ],
    ["too large", () => tooLarge()],
    [
      "waiting for a decision",
      () => ({
        kind: "needs_decision",
        question: "Which?",
        choices: ["Books", "Maps"],
        wouldChoose: "Books",
      }),
    ],
    ["worth doing, for a trouble that was seen", () => worthDoing({ request: "Sell books.\n\nRefs #1" })],
    [
      "worth doing",
      () =>
        worthDoing({
          trouble: { kind: "no_case", costOfOneCase: "One book sold for nothing." },
          harm: "Old prices are lost.",
          comesAfter: [2],
          files: [
            { path: BOOKS_FILE, isNew: false },
            { path: "src/maps.ts", isNew: true },
          ],
          size: "medium",
          request: "Sell each book at its price.\n\nRefs #1",
        }),
    ],
  ])("is recorded as it was said: %s", async (_kind, answerAt) => {
    const { problems, first, trunk } = await readTwoIssues(answerAt);
    expect(problems).toEqual([]);
    expect(first?.answer).toEqual(answerAt(trunk));
    expect(first).toMatchObject({ number: 1, title: "Issue 1", commit: trunk });
    expect(first).not.toHaveProperty("suggestion");
  });

  it("keeps the better way that the reader suggests, whatever the kind of the answer", async () => {
    const suggestion = { better: "Sell maps first.", why: "More people ask for them." };
    const { first } = await readTwoIssues(() => ({ kind: "same_as", issue: 2 }), suggestion);
    expect(first).toMatchObject({ answer: { kind: "same_as", issue: 2 }, suggestion });
  });

  it("is partly done, and not done, when a single point has no proof", async () => {
    const { first, trunk, problems } = await readTwoIssues((commit) => ({
      kind: "done",
      commit,
      points: [pointShown(), { point: "Maps are sold." }],
      left: workLeft(),
    }));
    expect(problems).toEqual([]);
    expect(first?.answer).toEqual({
      kind: "partly_done",
      commit: trunk,
      points: [pointShown()],
      missing: ["Maps are sold."],
      left: workLeft(),
    });
  });

  it("holds the whole id of a commit that was named by its start", async () => {
    const START_OF_ID = "abcdef1";
    const { app, read, answerWith, answerOf } = issuesUnderReading({ issues: 2 });
    const { world } = app;
    world.findCommitOnTrunk = async (_project, named, trunk) => (named === START_OF_ID ? trunk : undefined);
    answerWith({
      1: { kind: "done", commit: START_OF_ID, points: [pointShown()] },
      2: { kind: "out_of_date", changed: "So.", proof: { kind: "commit", commit: START_OF_ID } },
    });
    expect(await read()).toEqual({ problems: [] });
    expect((await answerOf(1))?.answer).toMatchObject({ kind: "done", commit: world.trunk });
    expect((await answerOf(2))?.answer).toMatchObject({ proof: { kind: "commit", commit: world.trunk } });
  });

  it("ends the request with the reference to its own issue, once", async () => {
    const { first } = await readTwoIssues(() => worthDoing({ request: "Sell books. Refs #11" }));
    expect(first?.answer).toMatchObject({ request: "Sell books. Refs #11\n\nRefs #1" });
  });

  it("cuts a sentence that is too long, and looks for a quote whatever its blanks", async () => {
    const long = "x".repeat(MAX_WORDS_OF_ISSUE_ANSWER_CHARS + 1);
    const quote = LINE_OF_TEST.replace(" a book", "\n   a  book");
    const { first } = await readTwoIssues((commit) => ({
      kind: "done",
      commit,
      points: [pointShown(long, proofInTest({ quote }))],
    }));
    const point = `${"x".repeat(MAX_WORDS_OF_ISSUE_ANSWER_CHARS - 6)} [cut]`;
    expect(first?.answer).toMatchObject({ kind: "done", points: [pointShown(point)] });
  });

  it("keeps the start of a quote that is too long, once it is found whole up to there", async () => {
    const { app, read, answerOf, answerWith } = issuesUnderReading({ issues: 1 });
    const line = "books ".repeat(200).trim();
    app.world.memory.repository.land("long.txt", line);
    answerWith({
      1: { kind: "out_of_date", changed: "So.", proof: { kind: "file", file: "long.txt", quote: line } },
    });
    await read();
    const quote = line.slice(0, MAX_QUOTE_OF_ISSUE_ANSWER_CHARS);
    expect((await answerOf(1))?.answer).toMatchObject({ proof: { file: "long.txt", quote } });
  });
});

describe("what a reader says of an issue, when a proof does not hold", () => {
  const byFile = (proof: object) => () => ({
    kind: "out_of_date",
    changed: "Books have a price.",
    proof: { kind: "file", ...proofInTest(proof) },
  });
  const done = (points: readonly object[], commit?: string) => (trunk: string) => ({
    kind: "done",
    commit: commit ?? trunk,
    points,
  });
  const NOT_IN_TEST = `its quote is not in the file "${TEST_OF_BOOKS}"`;

  it.each<[string, (trunk: string) => unknown, string]>([
    [
      "a commit that is not on the trunk",
      done([pointShown()], NO_COMMIT),
      `the commit "${NO_COMMIT}" is not on the trunk`,
    ],
    ["no commit at all", done([pointShown()], "main"), 'the commit "main" is not on the trunk'],
    [
      "one quote of two that is not in its file",
      done([pointShown(), pointShown("Maps.", proofInTest({ quote: "sells a map at its price" }))]),
      NOT_IN_TEST,
    ],
    ["a done with no point", done([]), "it shows none of what the issue asks"],
    ["a done with no proof", done([{ point: "Books." }]), "it shows none of what the issue asks"],
    [
      "a part that is there with a false quote",
      (commit) => ({
        kind: "partly_done",
        commit,
        points: [pointShown("Books.", proofInTest({ quote: "sells a map at its price" }))],
        missing: ["Maps."],
        left: workLeft(),
      }),
      NOT_IN_TEST,
    ],
    [
      "a file that is not there",
      byFile({ file: "src/maps.ts" }),
      'the file "src/maps.ts" is not on the trunk',
    ],
    [
      "a file with a name that is no name",
      byFile({ file: `src/\n${"x".repeat(300)}` }),
      `the file "src/ ${"x".repeat(189)} [cut]" is not on the trunk`,
    ],
    [
      "a quote too short to show anything",
      byFile({ quote: "sells a boo" }),
      `its quote of "${TEST_OF_BOOKS}" is shorter than 12 characters`,
    ],
    [
      "a change by a commit that is not there",
      () => ({ kind: "out_of_date", changed: "So.", proof: { kind: "commit", commit: NO_COMMIT } }),
      `the commit "${NO_COMMIT}" is not on the trunk`,
    ],
    ["the issue itself as the other one", () => ({ kind: "same_as", issue: 1 }), "it names the issue itself"],
    [
      "an issue that is not open as the other one",
      () => ({ kind: "same_as", issue: 9 }),
      "the issue #9 that it names is not open",
    ],
    [
      "the issue itself as one before it",
      () => worthDoing({ comesAfter: [2, 1] }),
      "it names the issue itself",
    ],
    [
      "an issue that is not open as one before it",
      () => worthDoing({ comesAfter: [2, 9] }),
      "the issue #9 that it names is not open",
    ],
    [
      "a file to touch that is neither there nor new",
      () =>
        worthDoing({
          files: [
            { path: BOOKS_FILE, isNew: false },
            { path: "src/maps.ts", isNew: false },
          ],
        }),
      'the file "src/maps.ts" is not on the trunk, and is not said to be new',
    ],
    [
      "a request with no room for its reference",
      () => worthDoing({ request: "x".repeat(MAX_OWN_REQUEST_CHARS - "\n\nRefs #1".length + 1) }),
      "its request and the reference to the issue pass 8000 characters",
    ],
  ])("is dropped, and the issue is not known: %s", async (_what, answerAt, why) => {
    const { problems, first } = await readTwoIssues(answerAt, { better: "Sell maps.", why: "So." });
    expect(first?.answer).toEqual({ kind: "not_known", why });
    expect(first).not.toHaveProperty("suggestion");
    expect(problems).toEqual([`What was said of the issue #1 was dropped: ${why}`]);
  });

  it("takes a quote of exactly the least length", async () => {
    const { first } = await readTwoIssues(byFile({ quote: "sells a book" }));
    expect(first?.answer).toMatchObject({ kind: "out_of_date", proof: { quote: "sells a book" } });
  });

  it.each([
    ["exactly as long as a request may be", MAX_OWN_REQUEST_CHARS],
    ["longer than a request aims at", TARGET_OWN_REQUEST_CHARS + 1],
  ])("keeps whole a request %s", async (_what, chars) => {
    const request = `${"x".repeat(chars - "Refs #1".length)}Refs #1`;
    const { first } = await readTwoIssues(() => worthDoing({ request }));
    expect(first?.answer).toMatchObject({ kind: "worth_doing", request });
  });
});
