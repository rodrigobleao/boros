import { CommitIdSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { fittedInterviewAnswerFrom, givenInterviewAnswer } from "../../testing/interviews.ts";
import { CHECK_WITH_EVERY_FIELD, interviewNamed } from "../../testing/kept-interviews.ts";
import type { FittedInterviewAnswer } from "../interview-fitting.ts";
import { type InterviewToShow, writeInterviewAsText } from "../interview-shown.ts";

const { answer: ANSWER_WITH_EVERY_FIELD } = CHECK_WITH_EVERY_FIELD;

const EVERY_FIELD: InterviewToShow = {
  check: {
    ...CHECK_WITH_EVERY_FIELD,
    answer: { ...ANSWER_WITH_EVERY_FIELD, decided: ANSWER_WITH_EVERY_FIELD.decided.toReversed() },
    improvementsWithSourceNotFound: [],
  },
  interview: interviewNamed("orders"),
  commitRead: CommitIdSchema.parse("a".repeat(40)),
  route: { runtime: "claude", model: "large-model", effort: "high", variant: "beta" },
  usageOfRuns: [
    {
      ...NO_USAGE,
      inputTokens: 1_000,
      cacheWriteTokens: 200,
      cacheReadTokens: 3_000,
      outputTokens: 400,
      costMicroUsd: 70_000,
    },
    { ...NO_USAGE, inputTokens: 10, costMicroUsd: 60_000 },
  ],
  research: { kind: "made" },
  expectedCost: { costMicroUsd: 10_500_000, mergedStreams: 7 },
  goesOnFrom: { kind: "correction", answer: interviewNamed("books") },
};

const TEXT_WITH_EVERY_FIELD = `What was understood

  kind of work: project
  as boros read it: The owner wants the orders in a file
  settled by the command itself, and no choice of boros:
  - The file is a CSV
  - It has a header

How it will be

  b1  With two orders, the file has two lines after its header
  b2  With no order, the file has its header alone

What others do

  m1  does: Another shop lets its owner pick two days
      rests on page: https://example.com/days
      quote: pick any two days of the year
  Left out, since the page or its words were not found: 2 more things that others do.

What could be better

  None of this is in the work until the owner takes it.
  i1  asked: The orders of one month
      better: The orders between two days
      reason: A quarter is asked for as often
      rests on page: https://example.com/export
      quote: pick the first and the last day
      costs: One more field to fill in
      replaces: b1
      it would be: With two orders between the two days, the file has two lines after its header
      in the unit: export-orders
  examined, and why it stays:
  - A sheet with colours was looked at, and a plain file is read by every program

What was decided

  d2  point: Which separator the file has
      taken: A comma
      reason: The other export has one
      to change it later: one-way, it cannot be undone
      rests on code: src/export.ts:12
      quote: const SEPARATOR = ",";
  d1  point: Which end a line has
      taken: A line feed
      reason: A rule says it
      to change it later: costly
      rests on rule: AGENTS.md
      quote: Every line ends with a line feed
  d3  point: Where the file is written
      taken: Beside the others
      reason: It is found there
      to change it later: cheap
      rests on: judgment, since the source it named was not found

What is unsettled

  1.  open: Whether a refund is an order
      why: No file says it
      taken meanwhile: It is left out

What is out

  - No order is changed

The stages

  s1  stage: Orders in a file
      when it ends: A file is read
      why it comes there: Every stage reads it

The units of the first stage

  1.  unit: export-orders
      why: Orders are read outside
      holds: b1, b2, d1
      comes after: books
  2.  unit: file-ends
      why: The file is whole
      holds: d2, d3
      to look at first: it holds many points, and takes much for granted
      comes after: export-orders

What it is expected to cost

  A guess: $10.50 for 2 units.
  It is the median cost of 7 merged streams of the project, for each unit.

What was cut

  texts cut to their longest: understood, settled by the command 1

This answer

  corrects the answer: books
  id: orders
  commit read: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  answered by: claude large-model high beta
  consumed: 4610 tokens, $0.13, in 2 runs
`;

const TEXT_WITH_NO_UNIT = `What was understood

  kind of work: feature
  as boros read it: The command does not say what is wanted

What others do

  No research was made.

What could be better

  Nothing better was found.
  examined, and why it stays:
  - The shop as it is, since nothing else was named

This answer cannot be accepted

  The answer has no unit, so there is no work in it to accept.

This answer

  id: orders
  commit read: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  answered by: claude
  consumed: 1 token, $0.00, in 1 run
`;

const TEXT_WITH_NOTHING_FOUND_BY_CODE = `What was understood

  kind of work: feature
  as boros read it: The owner wants the orders of a month in a file
  settled by the command itself, and no choice of boros:
  - The file is a CSV

How it will be

  b1  With two orders in the month, the file has two lines after its header

What others do

  Research was made, and it found nothing of what others do.

What could be better

  Nothing better was found.
  examined, and why it stays:
  - A sheet with colours was looked at, and a plain file is read by every program

What is unsettled

  1.  open: Whether a refund is an order
      why: No file of the project says it
      taken meanwhile: A refund is left out

What is out

  - No order is changed

The units

  1.  unit: export-orders
      why: Orders can be read outside the shop
      holds: b1

This answer

  is the next stage after the answer: books
  id: orders
  commit read: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  answered by: claude
  consumed: 1 token, $0.00, in 1 run
`;

function showWhereNothingWasFound(
  answer: FittedInterviewAnswer,
  changed: Partial<InterviewToShow> = {},
): string {
  return writeInterviewAsText({
    check: {
      kind: "passed",
      answer,
      pointsWithSourceNotFound: [],
      improvementsWithSourceNotFound: [],
      marketEntriesNotFound: 0,
      unitsWithManyPoints: [],
    },
    interview: interviewNamed("orders"),
    commitRead: CommitIdSchema.parse("a".repeat(40)),
    route: { runtime: "claude" },
    usageOfRuns: [{ ...NO_USAGE, inputTokens: 1 }],
    research: { kind: "made" },
    ...changed,
  });
}

function changeAnswerWithEveryField(changed: Partial<FittedInterviewAnswer>): FittedInterviewAnswer {
  return { ...ANSWER_WITH_EVERY_FIELD, cutFields: [], ...changed };
}

describe("an answer of an interview as the owner reads it", () => {
  it("has every field in its place, and what cannot be undone first", () => {
    expect(writeInterviewAsText(EVERY_FIELD)).toBe(TEXT_WITH_EVERY_FIELD);
  });

  it("says that it cannot be accepted when it has no unit, and shows no unit and no cost", () => {
    const answer = fittedInterviewAnswerFrom({
      ...givenInterviewAnswer(),
      understood: "The command does not say what is wanted",
      said: [],
      behaviour: [],
      decided: [],
      examined: ["The shop as it is, since nothing else was named"],
      out: [],
      units: [],
      unsettled: [],
    });
    const { expectedCost } = EVERY_FIELD;
    expect(showWhereNothingWasFound(answer, { research: { kind: "none" }, expectedCost })).toBe(
      TEXT_WITH_NO_UNIT,
    );
  });

  it("says nothing of a cost, a cut or a lost source when there is none", () => {
    const answer = fittedInterviewAnswerFrom(givenInterviewAnswer({ decided: [] }));
    const goesOnFrom = { kind: "next_stage", answer: interviewNamed("books") } as const;
    expect(showWhereNothingWasFound(answer, { goesOnFrom })).toBe(TEXT_WITH_NOTHING_FOUND_BY_CODE);
  });
});

describe("what the code found of an answer", () => {
  it("is said at the improvement whose source was lost, and at no other", () => {
    const [improvement] = ANSWER_WITH_EVERY_FIELD.improvements;
    if (improvement === undefined) throw new Error("There is no improvement.");
    const { unit: _, ...ofNoUnit } = improvement;
    const source = { kind: "judgment" } as const;
    const lost = { ...ofNoUnit, id: "i1", source };
    const answer = changeAnswerWithEveryField({ improvements: [lost, { ...lost, id: "i2", source }] });
    const check = { ...CHECK_WITH_EVERY_FIELD, answer, improvementsWithSourceNotFound: ["i2"] };
    expect(writeInterviewAsText({ ...EVERY_FIELD, check })).toContain(`
  i1  asked: The orders of one month
      better: The orders between two days
      reason: A quarter is asked for as often
      rests on: judgment
      costs: One more field to fill in
      replaces: b1
      it would be: With two orders between the two days, the file has two lines after its header
  i2  asked: The orders of one month
      better: The orders between two days
      reason: A quarter is asked for as often
      rests on: judgment, since the source it named was not found
      costs: One more field to fill in
      replaces: b1
      it would be: With two orders between the two days, the file has two lines after its header
  examined, and why it stays:
`);
  });

  it("says nothing of what was examined when an improvement was found and nothing else was looked at", () => {
    const answer = changeAnswerWithEveryField({ examined: [] });
    expect(showWhereNothingWasFound(answer)).toContain(`
      in the unit: export-orders

What was decided
`);
  });

  it("keeps an entry of what others do, though no research is said to have been made", () => {
    expect(writeInterviewAsText({ ...EVERY_FIELD, research: { kind: "none" } })).toContain(`What others do

  No research was made.
  m1  does: Another shop lets its owner pick two days
      rests on page: https://example.com/days
`);
  });

  it("counts one thing that others do when one was left out, with no research too", () => {
    const answer = changeAnswerWithEveryField({ market: [] });
    const check = { ...CHECK_WITH_EVERY_FIELD, answer, marketEntriesNotFound: 1 };
    expect(
      writeInterviewAsText({ ...EVERY_FIELD, check, research: { kind: "none" } }),
    ).toContain(`What others do

  No research was made.
  Left out, since the page or its words were not found: 1 more thing that others do.

What could be better
`);
  });

  it("names each text that was cut by its id or its place, and each list by its words", () => {
    const cutFields = [
      "understood",
      "said",
      "said.9",
      "behaviour.0",
      "decided.1.source.quote",
      "improvements.0.statements.1",
      "market",
      "market.2.does",
      "stages.0.why",
      "out",
      "units.1.why",
    ];
    const answer = changeAnswerWithEveryField({ cutFields });
    expect(showWhereNothingWasFound(answer)).toContain(`What was cut

  texts cut to their longest: understood, settled by the command 10, b1, d2 source quote, i1 statements 2, m3 does, s1 why, units 2 why
  lists that keep their first entries alone: settled by the command, what others do, what is out

This answer
`);
  });

  it("says so when lists alone were cut", () => {
    const answer = changeAnswerWithEveryField({ cutFields: ["out"] });
    expect(showWhereNothingWasFound(answer)).toContain(`What was cut

  lists that keep their first entries alone: what is out

This answer
`);
  });

  it("says that nothing was consumed when no run is known", () => {
    expect(writeInterviewAsText({ ...EVERY_FIELD, usageOfRuns: [] })).toContain(
      "\n  consumed: 0 tokens, $0.00, in 0 runs\n",
    );
  });

  it("says that what was consumed is the least it can be when a run does not know its part", () => {
    const usageOfRuns = [
      { ...NO_USAGE, inputTokens: 5 },
      { ...NO_USAGE, notKnown: true as const },
    ];
    expect(writeInterviewAsText({ ...EVERY_FIELD, usageOfRuns })).toContain(
      "\n  consumed: at least 5 tokens, $0.00, in 2 runs, since a part of it is not known\n",
    );
  });
});
