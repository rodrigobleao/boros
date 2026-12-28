import { describe, expect, it } from "vitest";
import {
  ANALYST_JSON_SCHEMA,
  ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
  AnalystAnswerSchema,
  isGoOnOffered,
} from "../analyst-answer.ts";

describe("what an analyst may answer", () => {
  it("is to go on, with a forecast in dollars and why, to have the rest planned again or to end, with the reason, and each field says what it is", () => {
    expect(ANALYST_JSON_SCHEMA).toEqual({
      type: "object",
      properties: {
        answer: {
          type: "string",
          enum: ["go_on", "replan", "end"],
          description:
            "go_on: the work goes on as it is planned, under the new forecast. replan: the step that the work is at and every step after it get a new plan, which brings a new forecast. end: the work stops here, unfinished, and what was done is kept",
        },
        forecastUsd: {
          type: "number",
          description:
            "Only with go_on, which is refused without it: the new forecast, in dollars, which is what the whole work will have cost when it is done, with what it already spent and this session in it. One that is not above what was spent is refused",
        },
        why: {
          type: "string",
          description:
            "With go_on, why the work costs that much, in a sentence or two. With replan, why the rest needs a new plan, in one sentence: it is what the planner will read. With end, the reason the work ends, in one sentence: it is what the owner of the work will read. At most 500 characters",
        },
      },
      required: ["answer", "why"],
      additionalProperties: false,
    });
  });

  it("is only to have the rest planned again or to end, with the reason, when nothing moved", () => {
    expect(ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED).toEqual({
      type: "object",
      properties: {
        answer: {
          type: "string",
          enum: ["replan", "end"],
          description:
            "replan: the step that the work is at and every step after it get a new plan, which brings a new forecast. end: the work stops here, unfinished, and what was done is kept",
        },
        why: {
          type: "string",
          description:
            "With replan, why the rest needs a new plan, in one sentence: it is what the planner will read. With end, the reason the work ends, in one sentence: it is what the owner of the work will read. At most 500 characters",
        },
      },
      required: ["answer", "why"],
      additionalProperties: false,
    });
  });

  it("can be read from its schema: whether going on is offered, and never by one of another shape", () => {
    expect(isGoOnOffered(ANALYST_JSON_SCHEMA)).toBe(true);
    const others = [
      ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
      {},
      { properties: { status: { enum: ["go_on"] } } },
    ];
    expect(others.filter(isGoOnOffered)).toEqual([]);
  });

  it("is read as a go on when it has all three, and refused with one missing, empty or of another kind", () => {
    const answer = { answer: "go_on", forecastUsd: 90.5, why: "Only the page is left." };
    expect(AnalystAnswerSchema.parse(answer)).toEqual(answer);
    expect(AnalystAnswerSchema.parse({ ...answer, why: ` ${answer.why}\n` })).toEqual(answer);
    const wrong = [
      { ...answer, answer: "stop" },
      { ...answer, forecastUsd: 0 },
      { ...answer, forecastUsd: -1 },
      { ...answer, forecastUsd: "90" },
      { ...answer, why: "" },
      { ...answer, why: " \n" },
      { answer: "go_on", forecastUsd: 90.5 },
      { answer: "go_on", why: "Only the page is left." },
      { forecastUsd: 90.5, why: "Only the page is left." },
    ];
    expect(wrong.filter((each) => AnalystAnswerSchema.safeParse(each).success)).toEqual([]);
  });

  it.each(["replan", "end"])(
    "is read as `%s` with its reason alone, and refused when the reason is missing or says nothing",
    (name) => {
      const answer = { answer: name, why: "The shop keeps no price to export." };
      expect(AnalystAnswerSchema.parse(answer)).toEqual(answer);
      expect(AnalystAnswerSchema.parse({ ...answer, why: ` ${answer.why}\n`, forecastUsd: 90.5 })).toEqual(
        answer,
      );
      const wrong = [
        { answer: name },
        { ...answer, why: "" },
        { ...answer, why: " \n" },
        { ...answer, why: 7 },
      ];
      expect(wrong.filter((each) => AnalystAnswerSchema.safeParse(each).success)).toEqual([]);
    },
  );
});
