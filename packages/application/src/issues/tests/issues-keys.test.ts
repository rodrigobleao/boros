import { describe, expect, it } from "vitest";
import {
  MAX_QUOTE_OF_ISSUE_ANSWER_CHARS,
  MAX_WORDS_OF_ISSUE_ANSWER_CHARS,
} from "../../reports/issue-answer.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "../../testing/printed-keys.ts";
import { issuesUnderReading, worthDoing } from "../../testing/readings-of-issues.ts";

const outOfDateByQuote = (quote: string) => ({
  kind: "out_of_date",
  changed: "So.",
  proof: { kind: "file", file: "keys.txt", quote },
});

async function readOneIssue(answer: unknown) {
  const under = issuesUnderReading({ issues: 1 });
  under.app.world.memory.repository.land("keys.txt", `sold with ${PRINTED_KEY}\n${"books ".repeat(200)}`);
  under.answerWith({ 1: answer });
  const { problems } = await under.read();
  expect(holdsPartOfPrintedKey(JSON.stringify([problems, await under.looks()]))).toBe(false);
  return (await under.answerOf(1))?.answer;
}

describe("a key in what a reader says of an issue", () => {
  it("is recorded as a mark, in the words and in the request that it writes again", async () => {
    const answer = worthDoing({ worth: TEXT_WITH_KEY, harm: TEXT_WITH_KEY, request: TEXT_WITH_KEY });
    expect(await readOneIssue(answer)).toMatchObject({
      kind: "worth_doing",
      worth: TEXT_WITH_MARK,
      harm: TEXT_WITH_MARK,
      request: `${TEXT_WITH_MARK}\n\nRefs #1`,
    });
  });

  it("is recorded in no part, also where the words are cut", async () => {
    for (const worth of writeTextsWithKeyAtCut(MAX_WORDS_OF_ISSUE_ANSWER_CHARS)) {
      expect(await readOneIssue(worthDoing({ worth }))).toMatchObject({
        worth: expect.stringContaining(MARK_OF_PRINTED_KEY),
      });
    }
  });

  it("is no proof when it is in a quote, which is dropped and recorded in no part", async () => {
    const atCut = `${"books ".repeat(200).slice(0, MAX_QUOTE_OF_ISSUE_ANSWER_CHARS - 20)} ${PRINTED_KEY}`;
    for (const quote of [`sold with ${PRINTED_KEY}`, atCut]) {
      expect(await readOneIssue(outOfDateByQuote(quote))).toEqual({
        kind: "not_known",
        why: 'its quote is not in the file "keys.txt"',
      });
    }
  });

  it("is recorded as a mark when it is in why a run gave no answer, for each of its issues", async () => {
    const { app, read, looks, answerOf } = issuesUnderReading({ issues: 1 });
    app.world.onPropose = () => ({ kind: "failed", why: TEXT_WITH_KEY });
    const told = { problems: [`The open issues were not read. ${TEXT_WITH_MARK}`] };
    expect(await read()).toEqual(told);
    expect(await read()).toEqual(told);
    expect((await answerOf(1))?.answer).toEqual({
      kind: "not_known",
      why: `its reader gave no answer. ${TEXT_WITH_MARK}`,
    });
    expect(holdsPartOfPrintedKey(JSON.stringify(await looks()))).toBe(false);
  });
});
