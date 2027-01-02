import { OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { InterviewEntry } from "../../requests/interview-home.ts";
import { interviewToAsk } from "../../testing/asked-interviews.ts";
import {
  CHECK_WITH_EVERY_FIELD,
  interviewAnswerEntry,
  interviewIn,
  interviewNamed,
  interviewRunEntry,
  keepInterviewEntries,
} from "../../testing/kept-interviews.ts";

const EARLIER = interviewNamed("orders");
const ASKED_NOW = interviewNamed("orders-again");

const CORRECTION = {
  kind: "correction",
  interview: ASKED_NOW,
  command: "Sell maps.",
  earlier: EARLIER,
} as const;
const NEXT_STAGE = { kind: "next_stage", interview: ASKED_NOW, earlier: EARLIER } as const;

const OF_ANOTHER_PROJECT = interviewAnswerEntry({ project: ProjectIdSchema.parse("library") });
const OF_ANOTHER_ORGANIZATION = interviewAnswerEntry({ organization: OrganizationIdSchema.parse("globex") });
const UNREADABLE = interviewAnswerEntry({ route: { runtime: "" } });

const NOT_THERE = "This project has no interview with the id orders. Nothing was asked.";
const NO_ANSWER_THERE =
  "The interview orders gave no answer, so there is nothing to go on from. Nothing was asked.";
const CANNOT_BE_READ =
  "An answer is kept under the id orders, and this boros cannot read it. Nothing was asked.";

const withStages = (count: number) => {
  const { answer } = CHECK_WITH_EVERY_FIELD;
  const stages = Array.from({ length: count }, (_, place) => ({
    id: `s${place + 1}`,
    name: `Stage ${place + 1}`,
    ends: "A file is read",
    why: "Every stage reads it",
  }));
  return interviewAnswerEntry({ checked: { ...CHECK_WITH_EVERY_FIELD, answer: { ...answer, stages } } });
};

type KeptBefore = readonly [string, readonly InterviewEntry[], string];

const NOTHING_TO_GO_ON_FROM: readonly KeptBefore[] = [
  ["is not there", [], NOT_THERE],
  ["is of another project", [OF_ANOTHER_PROJECT], NOT_THERE],
  ["is of another organization", [OF_ANOTHER_ORGANIZATION], NOT_THERE],
  ["ended with no answer", [interviewRunEntry("interview-orders-1")], NO_ANSWER_THERE],
  ["holds an answer that this boros cannot read", [UNREADABLE], CANNOT_BE_READ],
];

describe.each([CORRECTION, NEXT_STAGE])("an interview that is asked as a $kind", (toAnswer) => {
  it.each(NOTHING_TO_GO_ON_FROM)(
    "is refused when the earlier one %s, with no remote read and no run",
    async (_, entries, why) => {
      const { app, askTo, asked, filesRead, kept, trunkReads } = interviewToAsk();
      await keepInterviewEntries(app.store, ...entries);
      const before = await kept();
      expect(await askTo(toAnswer)).toEqual({ kind: "unanswered", why });
      expect(trunkReads()).toBe(0);
      expect(filesRead).toEqual([]);
      expect(asked()).toEqual([]);
      expect(await kept()).toEqual(before);
      expect(await interviewIn(app.store, ASKED_NOW)).toEqual({ kind: "none" });
    },
  );

  it("names the earlier id in a refusal with nothing in it that cannot be seen", async () => {
    const { askTo } = interviewToAsk();
    expect(await askTo({ ...toAnswer, earlier: interviewNamed("or\u001b[31mders\n") })).toEqual({
      kind: "unanswered",
      why: expect.stringMatching(
        /^This project has no interview with the id [\x20-\x7e]+\. Nothing was asked\.$/,
      ),
    });
  });
});

describe("the stages of the earlier answer", () => {
  it.each([0, 1])("leave no next one when it lists %i", async (count) => {
    const { app, askTo, asked, filesRead, trunkReads } = interviewToAsk();
    await keepInterviewEntries(app.store, withStages(count));
    expect(await askTo(NEXT_STAGE)).toEqual({
      kind: "unanswered",
      why: "No stage is left after the one that the answer orders already holds. Nothing was asked.",
    });
    expect(trunkReads()).toBe(0);
    expect(filesRead).toEqual([]);
    expect(asked()).toEqual([]);
  });

  it("leave a next one when it lists two", async () => {
    const { app, askTo } = interviewToAsk();
    await keepInterviewEntries(app.store, withStages(2));
    expect(await askTo(NEXT_STAGE)).toMatchObject({ kind: "answered" });
  });

  it.each([0, 1])("do not matter to a correction, as when it lists %i", async (count) => {
    const { app, askTo } = interviewToAsk();
    await keepInterviewEntries(app.store, withStages(count));
    expect(await askTo(CORRECTION)).toMatchObject({ kind: "answered" });
  });
});
