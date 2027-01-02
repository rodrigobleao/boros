import { describe, expect, it } from "vitest";
import { pointShown, tooLarge, workLeft, worthDoing } from "../../testing/readings-of-issues.ts";
import { findWorkOfAnswer, IssueAnswerSchema } from "../issue-answer.ts";

const done = { kind: "done", commit: "a".repeat(40), points: [pointShown()] };
const decision = { question: "Which?", choices: ["Books", "Maps"], wouldChoose: "Books" };
const outOfDate = { changed: "So.", proof: { kind: "commit", commit: "a".repeat(40) } };
const { request: _request, ...worthDoingAlone } = worthDoing();
const withoutRequest = { ...worthDoingAlone, requestTooLong: { chars: 8_001, limit: 8_000 } };
const { left: _left, ...tooLargeBefore } = tooLarge();

describe("the work that an answer about an issue says", () => {
  it.each<[string, object, object]>([
    ["worth doing", worthDoing(), { kind: "said", work: workLeft() }],
    ["worth doing, with a request too long to keep", withoutRequest, { kind: "said", work: workLeft() }],
    ["too large", tooLarge(), { kind: "said", work: workLeft({ files: [] }) }],
    ["too large, before the work was asked", tooLargeBefore, { kind: "written_before_it_was_asked" }],
    ["done", done, { kind: "no_work_to_do", said: "done" }],
    [
      "the same as another",
      { kind: "same_as", issue: 7 },
      { kind: "no_work_to_do", said: "same_as", sameAs: 7 },
    ],
    ["out of date", { kind: "out_of_date", ...outOfDate }, { kind: "no_work_to_do", said: "out_of_date" }],
    [
      "waiting for a decision",
      { kind: "needs_decision", ...decision },
      { kind: "no_work_to_do", said: "needs_decision" },
    ],
    ["not known", { kind: "not_known", why: "So." }, { kind: "not_known" }],
  ])("is told of one that is %s", (_what, answer, work) => {
    expect(findWorkOfAnswer(IssueAnswerSchema.parse(answer))).toEqual(work);
  });
});
