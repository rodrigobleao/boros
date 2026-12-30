import { CommitIdSchema, EffectIdSchema, InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Look } from "../../reports/look.ts";
import { issuesUnderReading, START_OF_READINGS, worthDoing } from "../../testing/readings-of-issues.ts";

const ROUND = `issues-${START_OF_READINGS}`;
const TOO_LARGE = {
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
};

describe("a record that another boros wrote", () => {
  const issue = { number: 1, title: "Issue 1", changedAt: InstantSchema.parse(1), digest: "another" };
  const commit = CommitIdSchema.parse("a".repeat(40));

  async function readAfter(...written: readonly (readonly [string, object])[]) {
    const under = issuesUnderReading({ issues: 1 });
    const { project, app } = under;
    for (const [name, issues] of written) {
      const look: Look = {
        run: EffectIdSchema.parse(name),
        organization: project.organization,
        project: project.id,
        recordedAt: InstantSchema.parse(START_OF_READINGS - MS_PER_DAY),
        usage: NO_USAGE,
        ending: "answered",
        opened: [],
      };
      const ofNewerBoros: Look = Object.assign(look, { issues });
      await app.store.transaction((tx) => tx.recordLook(ofNewerBoros));
    }
    return under;
  }

  it("ends a round whose answer a newer boros wrote in a form of its own, and reads its issues again", async () => {
    const { read, asked, answerWith, answerOf } = await readAfter(
      ["propose-issues-5-asked", { kind: "asked", round: "issues-5", commit, issues: [issue] }],
      ["propose-issues-5-1", { kind: "weighed", round: "issues-5" }],
    );
    answerWith({ 1: TOO_LARGE });
    expect(await read()).toEqual({ problems: [] });
    expect(asked().map(({ run }) => run.id)).toEqual([`propose-${ROUND}-1`]);
    expect((await answerOf(1))?.answer).toEqual(TOO_LARGE);
  });

  it("ends no round but its own, when the name of its round only starts like another", async () => {
    const { read, asked, answerWith, answerOf } = await readAfter(
      ["propose-issues-5-asked", { kind: "asked", round: "issues-5", commit, issues: [issue] }],
      ["propose-issues-57-1", { kind: "weighed", round: "issues-57" }],
    );
    answerWith({ 1: TOO_LARGE });
    expect(await read()).toEqual({ problems: [] });
    expect(asked().map(({ run }) => run.id)).toEqual(["propose-issues-5-1"]);
    expect((await answerOf(1))?.answer).toEqual(TOO_LARGE);
  });

  it("leaves an issue to be read when it was only compared with an answer that cannot be read", async () => {
    const { number, changedAt } = issue;
    const { read, answerWith, answerOf, numbersAsked } = await readAfter(
      ["propose-issues-5-1", { kind: "weighed", round: "issues-5" }],
      ["propose-issues-6-unchanged", { kind: "unchanged", issues: [{ number, changedAt }] }],
    );
    expect(await answerOf(1)).toBeUndefined();
    answerWith({ 1: TOO_LARGE });
    expect(await read()).toEqual({ problems: [] });
    expect(numbersAsked()).toEqual([[1]]);
  });

  it("stands as an answer that is not known when only its kind is new", async () => {
    const answered = { ...issue, answer: { kind: "postponed_by_law", why: "So." } };
    const { answerOf } = await readAfter([
      "propose-issues-5-1",
      { kind: "read", round: "issues-5", commit, issues: [answered] },
    ]);
    expect(await answerOf(1)).toMatchObject({
      number: 1,
      answer: {
        kind: "not_known",
        why: "A newer boros wrote this answer, and this one cannot read it.",
      },
    });
  });

  const answerRecordedAs = async (answer: object) => {
    const issues = [{ ...issue, answer }];
    const { answerOf } = await readAfter([
      "propose-issues-5-1",
      { kind: "read", round: "issues-5", commit, issues },
    ]);
    return (await answerOf(1))?.answer;
  };

  it("reads the same when an older boros wrote it, with a request", async () => {
    const answer = worthDoing({ harm: "Old prices are lost.", request: "Sell books.\n\nRefs #1" });
    expect(await answerRecordedAs(answer)).toStrictEqual(answer);
  });

  const TOO_LONG = { chars: 8_001, limit: 8_000 };

  it("reads the same when it says why it has no request", async () => {
    const { request: _request, ...rest } = worthDoing();
    const answer = { ...rest, requestTooLong: TOO_LONG };
    expect(await answerRecordedAs(answer)).toStrictEqual(answer);
  });

  it.each<[string, object]>([
    ["both a request and why there is none", { requestTooLong: TOO_LONG }],
    ["neither a request nor why there is none", { request: undefined }],
    ["an empty request", { request: " " }],
    ["a request over the limit", { request: "x".repeat(8_001) }],
    ["a length of nothing", { request: undefined, requestTooLong: { ...TOO_LONG, chars: 0 } }],
    ["half a character", { request: undefined, requestTooLong: { ...TOO_LONG, chars: 8_000.5 } }],
    ["a limit of nothing", { request: undefined, requestTooLong: { ...TOO_LONG, limit: 0 } }],
    ["no limit", { request: undefined, requestTooLong: { chars: 8_001 } }],
  ])("is not known when it is worth doing with %s", async (_what, told) => {
    expect(await answerRecordedAs(worthDoing(told))).toEqual({
      kind: "not_known",
      why: "A newer boros wrote this answer, and this one cannot read it.",
    });
  });
});
