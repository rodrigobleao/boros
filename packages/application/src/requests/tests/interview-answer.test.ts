import { MAX_AFTER_STREAMS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { givenInterviewAnswer, givenInterviewPoint, givenInterviewUnit } from "../../testing/interviews.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { INTERVIEW_JSON_SCHEMA, InterviewAnswerSchema, MAX_UNITS } from "../interview-answer.ts";

const BLANK = "the text is blank";
const texts = { type: "array", items: { type: "string" } };

const EXPECTED_SOURCE = {
  description: "What the choice rests on: a line of the project, a rule of the project, or your own judgment",
  anyOf: [
    {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["code", "rule"],
          description: "code for a line of the project, rule for a rule that the project wrote down",
        },
        path: { type: "string", description: "The file, as a path from the root of the repository" },
        line: { type: "integer", description: "The line where the quoted words start, when you know it" },
        quote: {
          type: "string",
          description: "The words of the file that show it, copied word for word. At most 200 characters",
        },
      },
      required: ["kind", "path", "quote"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["judgment"],
          description: "judgment when no line and no rule of the project says it",
        },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  ],
};

const EXPECTED_POINT = {
  type: "object",
  properties: {
    point: { type: "string", description: "What the command left open. At most 200 characters" },
    taken: {
      type: "string",
      description:
        "What is taken. It must be understood without its point: of all that is said here, only this reaches whoever does the work. At most 300 characters",
    },
    reason: {
      type: "string",
      description: "Why this is taken and not something else. At most 300 characters",
    },
    source: EXPECTED_SOURCE,
    change: {
      type: "string",
      enum: ["one-way", "costly", "cheap"],
      description: "What it costs to take something else later. one-way when it cannot be taken back",
    },
  },
  required: ["point", "taken", "reason", "source", "change"],
  additionalProperties: false,
};

const EXPECTED_UNIT = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Two to four words that name the unit, in lower case, joined by dashes",
    },
    why: {
      type: "string",
      description: "What the unit is for. It opens the request that the unit becomes. At most 300 characters",
    },
    holds: {
      ...texts,
      description:
        "The statements and the points that the unit carries out, each named by its letter and its place, counted from 1: b1 is the first of behaviour, d1 the first of decided. The why of the unit, its statements and what is taken for its points, a line each, have at most 2000 characters together: an answer with a longer unit is refused",
    },
    after: {
      ...texts,
      description:
        "What has to be done before the unit: names of other units of this answer, or of streams of the project. Empty when nothing has to",
    },
  },
  required: ["name", "why", "holds", "after"],
  additionalProperties: false,
};

const EXPECTED_UNSETTLED = {
  type: "object",
  properties: {
    what: { type: "string", description: "What could not be settled. At most 200 characters" },
    why: { type: "string", description: "Why it could not be settled. At most 300 characters" },
    taken: { type: "string", description: "What the work does meanwhile. At most 300 characters" },
  },
  required: ["what", "why", "taken"],
  additionalProperties: false,
};

const EXPECTED_ANSWER = {
  type: "object",
  properties: {
    understood: {
      type: "string",
      description:
        "One paragraph: what was asked and what it is for, as you read it. When the command says too little to work on, say that here, and answer no statement, no point and no unit. At most 500 characters",
    },
    said: {
      ...texts,
      description:
        "What the command itself settled, a sentence each, and nothing that you chose. At most 10 sentences of at most 200 characters each",
    },
    behaviour: {
      ...texts,
      description:
        "The whole behaviour of what was asked, one statement each, as a test could check it: in which case, what happens, what is seen. At most 30 statements of at most 300 characters each: an answer with more statements is refused",
    },
    decided: {
      type: "array",
      description:
        "Each point that the command left open, already decided. At most 12 points: an answer with more is refused",
      items: EXPECTED_POINT,
    },
    out: {
      ...texts,
      description:
        "What the work will not do, a sentence each. At most 10 sentences of at most 200 characters each",
    },
    units: {
      type: "array",
      description:
        "The work, cut into units that each become a request of their own. None when the command says too little to work on. At most 8 units: an answer with more is refused",
      items: EXPECTED_UNIT,
    },
    unsettled: {
      type: "array",
      description:
        "What could not be settled by reading the project. Empty when everything was. At most 3 entries: an answer with more is refused",
      items: EXPECTED_UNSETTLED,
    },
  },
  required: ["understood", "said", "behaviour", "decided", "out", "units", "unsettled"],
  additionalProperties: false,
};

describe("the answer of an interview as a model is told to hold it", () => {
  it("names every field and says every size", () => {
    expect(INTERVIEW_JSON_SCHEMA).toEqual(EXPECTED_ANSWER);
  });
});

describe("the answer of an interview as it is read", () => {
  it("may be over every length and every count", () => {
    const long = "x".repeat(10_000);
    const given = givenInterviewAnswer({
      understood: long,
      said: Array.from({ length: 50 }, () => long),
      behaviour: Array.from({ length: 50 }, () => long),
      decided: Array.from({ length: 50 }, () => givenInterviewPoint({ taken: long })),
      units: Array.from({ length: 50 }, () => givenInterviewUnit({ why: long })),
    });
    expect(InterviewAnswerSchema.parse(given)).toEqual(given);
  });

  it("has nothing in said, in out and in what a unit comes after when they are left out", () => {
    const { said: _said, out: _out, ...rest } = givenInterviewAnswer();
    const { after: _after, ...unit } = givenInterviewUnit();
    const read = InterviewAnswerSchema.parse({ ...rest, units: [unit] });
    expect(read).toEqual({ ...rest, said: [], out: [], units: [{ ...unit, after: [] }] });
  });

  it.each(["understood", "behaviour", "decided", "units", "unsettled"])("is refused without %s", (field) => {
    const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), [field]: undefined });
    expect(read.error?.issues.map(({ path }) => path)).toEqual([[field]]);
  });

  it("is refused when a unit does not say what it holds", () => {
    const { holds: _holds, ...unit } = givenInterviewUnit();
    const read = InterviewAnswerSchema.safeParse({ ...givenInterviewAnswer(), units: [unit] });
    expect(read.error?.issues.map(({ path }) => path)).toEqual([["units", 0, "holds"]]);
  });

  it("has every text on one line, and a path as it was written", () => {
    const path = " docs/two  spaces.md";
    const read = InterviewAnswerSchema.parse(
      givenInterviewAnswer({
        behaviour: ["\n In one case,\r\n\tthis  is seen. \n"],
        decided: [givenInterviewPoint({ source: { kind: "rule", path, quote: "two\n  lines" } })],
      }),
    );
    expect(read.behaviour).toEqual(["In one case, this is seen."]);
    expect(read.decided[0]?.source).toEqual({ kind: "rule", path, quote: "two lines" });
  });

  it("drops a question, and a path and a quote that judgment does not have", () => {
    const source = { kind: "judgment", path: "src/export.ts", quote: "the words" };
    const read = InterviewAnswerSchema.parse({
      ...givenInterviewAnswer(),
      question: "Which month?",
      decided: [{ ...givenInterviewPoint(), source }],
    });
    const decided = [givenInterviewPoint({ source: { kind: "judgment" } })];
    expect(read).toEqual(givenInterviewAnswer({ decided }));
  });

  it.each(["path", "quote"])("is refused when a source in the project has no %s, or a blank one", (field) => {
    const answerWith = (given: string | undefined) => ({
      ...givenInterviewAnswer(),
      decided: [
        { ...givenInterviewPoint(), source: { kind: "code", path: "a.ts", quote: "a", [field]: given } },
      ],
    });
    const where = ["decided", 0, "source", field];
    const missing = InterviewAnswerSchema.safeParse(answerWith(undefined));
    expect(missing.error?.issues.map(({ path }) => path)).toEqual([where]);
    expect(zodSays(InterviewAnswerSchema, answerWith(" \n "), where.join("."))).toBe(BLANK);
  });

  it.each([
    { field: "understood", changed: { understood: " " } },
    { field: "said.0", changed: { said: ["\n"] } },
    { field: "behaviour.0", changed: { behaviour: [""] } },
    { field: "decided.0.point", changed: { decided: [givenInterviewPoint({ point: "\t" })] } },
    { field: "decided.0.taken", changed: { decided: [givenInterviewPoint({ taken: "" })] } },
    { field: "decided.0.reason", changed: { decided: [givenInterviewPoint({ reason: " " })] } },
    { field: "out.0", changed: { out: [" "] } },
    { field: "units.0.name", changed: { units: [givenInterviewUnit({ name: " " })] } },
    { field: "units.0.why", changed: { units: [givenInterviewUnit({ why: " " })] } },
    { field: "units.0.holds.0", changed: { units: [givenInterviewUnit({ holds: [" "] })] } },
    { field: "units.0.after.0", changed: { units: [givenInterviewUnit({ after: [" "] })] } },
    { field: "unsettled.0.what", changed: { unsettled: [{ what: " ", why: "a", taken: "a" }] } },
    { field: "unsettled.0.why", changed: { unsettled: [{ what: "a", why: " ", taken: "a" }] } },
    { field: "unsettled.0.taken", changed: { unsettled: [{ what: "a", why: "a", taken: " " }] } },
  ])("is refused when $field is blank", ({ field, changed }) => {
    expect(zodSays(InterviewAnswerSchema, givenInterviewAnswer(changed), field)).toBe(BLANK);
  });
});

describe("a request opened for a unit of an accepted answer", () => {
  it("may name as many streams as an accepted answer of an interview opens units", () => {
    expect(MAX_AFTER_STREAMS).toBeGreaterThanOrEqual(MAX_UNITS);
  });
});
