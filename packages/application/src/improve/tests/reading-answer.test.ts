import { describe, expect, it } from "vitest";
import { READING_JSON_SCHEMA } from "../reading-answer.ts";

const TEXT = { type: "string" };

const EXPECTED_MEND = {
  description:
    "What mends the cause already, as you found it in the list of streams or in the history of the trunk: a stream by its name, a commit by its id, or none",
  anyOf: [
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["none"] } },
      required: ["kind"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["stream"] }, stream: TEXT },
      required: ["kind", "stream"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["commit"] }, commit: TEXT },
      required: ["kind", "commit"],
      additionalProperties: false,
    },
  ],
};

const EXPECTED_PROPOSAL = {
  type: "object",
  description:
    "What to change. Leave it out when something mends the cause already, or when you know of none",
  properties: {
    change: { type: "string", description: "What must be true once it is changed, and not how to do it" },
    size: { type: "string", enum: ["small", "large"] },
    number: {
      type: "string",
      description: "Which number of which signal should move once it is changed, and to what",
    },
  },
  required: ["change", "size", "number"],
  additionalProperties: false,
};

const EXPECTED_FINDING = {
  type: "object",
  properties: {
    signals: {
      type: "array",
      description: "The numbers of the signals that it rests on, one at least, each as S1",
      items: TEXT,
    },
    happened: { type: "string", description: "What happened, in one or two sentences" },
    quote: {
      type: "string",
      description:
        "What shows it, copied word for word from the history of a stream that one of these signals names. A finding whose quote is not there is dropped, also when it is in the list of the other streams",
    },
    cause: { type: "string", description: "Why it happened" },
    certainty: {
      type: "string",
      enum: ["certain", "guess"],
      description: "certain when you read what shows the cause, guess otherwise",
    },
    belongsTo: {
      type: "string",
      enum: ["request", "plan", "project_code", "boros", "outside"],
      description:
        "Where the cause is: in what was asked, in the plan of it, in the code of the project, in boros, the program that gives the work to agents and judges it, or outside them all, as in the machine or at a vendor",
    },
    mended: EXPECTED_MEND,
    proposal: EXPECTED_PROPOSAL,
    mayBeWrong: { type: "string", description: "Why this finding may be wrong" },
  },
  required: ["signals", "happened", "quote", "cause", "certainty", "belongsTo", "mended", "mayBeWrong"],
  additionalProperties: false,
};

const EXPECTED_ANSWER = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      description:
        "What is behind the signals, one entry for each cause, 3 at most. Empty when nothing shows a cause",
      items: EXPECTED_FINDING,
    },
    unexplained: {
      type: "array",
      description: "The numbers of the signals that you could not explain, each as S1",
      items: TEXT,
    },
  },
  required: ["findings", "unexplained"],
  additionalProperties: false,
};

describe("the answer of a daily reading as a model is told to hold it", () => {
  it("names every field, what each one is for and every value that it may have", () => {
    expect(READING_JSON_SCHEMA).toEqual(EXPECTED_ANSWER);
  });
});
