import { describe, expect, it } from "vitest";
import { MOST_STREAMS_HARMED } from "../../reports/issue-answer.ts";
import {
  issuesUnderReading,
  proofInTest,
  tooLarge,
  workLeft,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { MAX_PATH_OF_NEW_FILE_CHARS, MOST_FILES_OF_WORK } from "../issues-judgement.ts";

const MADE_KEY = `ghp_${"a1B2".repeat(9)}`;
const COMMIT_WITH_KEY = `src/${MADE_KEY}`;
const newFile = (path: string) => ({ path, isNew: true });
const listNewFiles = (count: number) =>
  Array.from({ length: count }, (_, index) => newFile(`src/${index}.ts`));

async function readAnswer(answer: unknown) {
  const { read, answerWith, answerOf } = issuesUnderReading({ issues: 1 });
  answerWith({ 1: answer });
  await read();
  return (await answerOf(1))?.answer;
}

describe("the names that a reader writes in its answer", () => {
  it.each<[string, unknown, string]>([
    [
      "a new file whose path holds a key",
      worthDoing({ files: [newFile(`src/${MADE_KEY}`)] }),
      'the new file "[a key: GitHub token]" has no path of a file',
    ],
    [
      "a new file, of the work left, whose path is too long",
      tooLarge({ left: workLeft({ files: [newFile("x".repeat(MAX_PATH_OF_NEW_FILE_CHARS + 1))] }) }),
      `the new file "${"x".repeat(194)} [cut]" has no path of a file`,
    ],
    [
      "a new file with no path",
      worthDoing({ files: [newFile("")] }),
      'the new file "" has no path of a file',
    ],
    [
      "more files than the work of an issue may name",
      worthDoing({ files: listNewFiles(MOST_FILES_OF_WORK + 1) }),
      "it names more than 200 files",
    ],
    [
      "a file that is not there and whose name holds a key",
      { kind: "out_of_date", changed: "So.", proof: { kind: "file", ...proofInTest({ file: MADE_KEY }) } },
      'the file "[a key: GitHub token]" is not on the trunk',
    ],
    [
      "a commit that is not there and whose name holds a key",
      { kind: "out_of_date", changed: "So.", proof: { kind: "commit", commit: COMMIT_WITH_KEY } },
      'the commit "[a key: GitHub token]" is not on the trunk',
    ],
  ])("drop the answer, and are not kept as they were written: %s", async (_what, answer, why) => {
    expect(await readAnswer(answer)).toEqual({ kind: "not_known", why });
  });

  it("are told to be a key when one stands where the name of a stream was asked", async () => {
    const trouble = { kind: "seen", streams: [{ stream: MADE_KEY, event: 2 }], where: "So." };
    expect(await readAnswer(worthDoing({ trouble }))).toEqual({
      kind: "not_known",
      why: "it is not in the form asked. What was wrong: answer.trouble.streams.0.stream (This is a key, and no name of a stream).",
    });
  });

  it("may be as many files and streams, and a path as long, as the limits say", async () => {
    const files = [newFile("x".repeat(MAX_PATH_OF_NEW_FILE_CHARS)), ...listNewFiles(MOST_FILES_OF_WORK - 1)];
    const streams = Array.from({ length: MOST_STREAMS_HARMED }, () => ({ stream: "books", event: 2 }));
    const trouble = { kind: "seen", streams, where: "So." };
    expect(await readAnswer(worthDoing({ files, trouble }))).toMatchObject({
      kind: "worth_doing",
      files,
      trouble,
    });
  });
});
