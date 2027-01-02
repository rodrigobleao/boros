import { CommitIdSchema, EffectIdSchema, InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type Look, LookSchema } from "../../reports/look.ts";
import {
  BOOKS_FILE,
  type IssuesUnderReading,
  issuesUnderReading,
  pointShown,
  proofInTest,
  TEST_OF_BOOKS,
  tooLarge,
  workLeft,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { tellWhatIssuesCameTo } from "../issues-found.ts";

const FILE_THAT_IS_NOT_THERE = { files: [{ path: "src/maps.ts", isNew: false }] };
const NOT_THERE = 'the file "src/maps.ts" is not on the trunk, and is not said to be new';

const partlyDone = (commit: string, told: object = {}) => ({
  kind: "partly_done",
  commit,
  points: [pointShown()],
  missing: ["Maps are sold."],
  ...told,
});

async function answerRecorded(answerAt: (trunk: string) => unknown) {
  const under = issuesUnderReading({ issues: 1 });
  under.answerWith({ 1: answerAt(under.app.world.trunk) });
  await under.read();
  return (await under.answerOf(1))?.answer;
}

describe("the work that an answer leaves to do", () => {
  it.each<[string, (trunk: string) => object]>([
    ["what is partly done", (commit) => partlyDone(commit, { left: workLeft({ size: "medium" }) })],
    ["what is too large", () => tooLarge({ left: workLeft({ work: "clean_up" }) })],
    [
      "a flaw of security that a file shows",
      () => worthDoing({ work: "security_flaw", flaw: proofInTest(), request: "Sell.\n\nRefs #1" }),
    ],
  ])("is recorded as it was said, of %s", async (_what, answerAt) => {
    const commit = issuesUnderReading().app.world.trunk;
    expect(await answerRecorded(answerAt)).toEqual(answerAt(commit));
  });

  it("is nothing for an issue whose points all have their proof, whatever was said of it", async () => {
    const done = { kind: "done", points: [pointShown()] };
    const answer = await answerRecorded((commit) => ({ ...done, commit, left: workLeft() }));
    expect(answer).toStrictEqual({ ...done, commit: expect.any(String) });
  });

  it.each<[string, (trunk: string) => unknown, string]>([
    [
      "work that is left in a file that is neither there nor new",
      (commit) => partlyDone(commit, { left: workLeft(FILE_THAT_IS_NOT_THERE) }),
      NOT_THERE,
    ],
    [
      "parts that touch a file that is neither there nor new",
      () => tooLarge({ left: workLeft(FILE_THAT_IS_NOT_THERE) }),
      NOT_THERE,
    ],
    [
      "a done with a point that has no proof, and nothing of the work that is left",
      (commit) => ({ kind: "done", commit, points: [pointShown(), { point: "Maps." }] }),
      "it says nothing of the work that is left",
    ],
    [
      "a flaw of security that nothing shows",
      () => worthDoing({ work: "security_flaw" }),
      "it shows no proof of the flaw of security",
    ],
    [
      "a flaw of security whose quote is not in its file",
      () => worthDoing({ work: "security_flaw", flaw: proofInTest({ quote: "sells a map at its price" }) }),
      `its quote is not in the file "${TEST_OF_BOOKS}"`,
    ],
  ])("has the answer dropped when it does not hold: %s", async (_what, answerAt, why) => {
    expect(await answerRecorded(answerAt)).toEqual({ kind: "not_known", why });
  });
});

describe("an answer that was written before the work that is left was asked", () => {
  const SEEN_TWICE = { kind: "seen", times: 2, where: "Two parks." };

  async function withAnswerInLog(answer: unknown): Promise<IssuesUnderReading> {
    const under = issuesUnderReading({ issues: 1 });
    await under.read();
    const [, last] = await under.looks();
    if (last?.issues?.kind !== "read") throw new Error("The issue was not read.");
    under.clock.advance(1);
    const issues = last.issues.issues.map((issue) => ({ ...issue, answer }));
    const look: Look = LookSchema.parse({
      ...last,
      run: EffectIdSchema.parse("propose-issues-old-1"),
      recordedAt: InstantSchema.parse(under.clock.now()),
      usage: NO_USAGE,
      issues: { ...last.issues, commit: CommitIdSchema.parse(under.app.world.trunk), issues },
    });
    await under.app.store.transaction((tx) => tx.recordLook(look));
    under.clock.advance(1);
    return under;
  }

  const { left: _left, ...tooLargeBefore } = tooLarge();

  it.each<[string, object]>([
    ["partly done", partlyDone("a".repeat(40))],
    ["too large", tooLargeBefore],
    ["worth doing, with how many times it was seen", worthDoing({ trouble: SEEN_TWICE })],
  ])("is read as it was, does not stand, and has its issue read again at once: %s", async (_what, before) => {
    const under = await withAnswerInLog(before);
    const { issues } = await tellWhatIssuesCameTo(under.app, under.project);
    expect(issues).toMatchObject([{ answer: before, state: "waits" }]);
    await under.read();
    expect(under.numbersAsked()).toEqual([[1], [1]]);
  });

  it("still stands when it says all that is asked now, as one worth doing for a trouble with no case", async () => {
    const before = worthDoing({
      trouble: { kind: "no_case", costOfOneCase: "An hour." },
      files: [{ path: BOOKS_FILE, isNew: false }],
    });
    const under = await withAnswerInLog(before);
    const { issues } = await tellWhatIssuesCameTo(under.app, under.project);
    expect(issues).toMatchObject([{ answer: before, state: "stands" }]);
  });
});
