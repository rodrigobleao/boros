import { describe, expect, it } from "vitest";
import { INTERVIEW_JSON_SCHEMA } from "../interview-json-schema.ts";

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

const EXPECTED_IMPROVEMENT = {
  type: "object",
  properties: {
    asked: { type: "string", description: "What was asked that could be better. At most 200 characters" },
    better: { type: "string", description: "What would be better. At most 300 characters" },
    reason: {
      type: "string",
      description: "Why it is better than what was asked. At most 300 characters",
    },
    source: EXPECTED_SOURCE,
    cost: {
      type: "string",
      description:
        "What it costs against what was asked: more work, a longer wait, something given up. At most 200 characters",
    },
    replaces: {
      ...texts,
      description:
        "The statements of behaviour whose place it would take, each named by its letter and its place: b1 is the first. Empty when it adds to what was asked and takes the place of nothing. An answer with two improvements that replace the same statement is refused",
    },
    statements: {
      ...texts,
      description:
        "What the work does once the improvement is taken, each statement as one of behaviour: of all that is said here, only these reach whoever does the work. 1 to 5 statements of at most 300 characters each: an answer with none or with more is refused",
    },
    unit: {
      type: "string",
      description:
        "The name of the unit of this answer that would hold the statements. Needed only when replaces is empty: otherwise the first unit that holds a replaced statement holds them",
    },
  },
  required: ["asked", "better", "reason", "source", "cost", "replaces", "statements"],
  additionalProperties: false,
};

const EXPECTED_MARKET_ENTRY = {
  type: "object",
  properties: {
    does: { type: "string", description: "Who does it, and what they do. At most 300 characters" },
    source: {
      type: "object",
      description: "The page that says it. An entry whose page does not hold its quote is left out",
      properties: {
        kind: { type: "string", enum: ["page"], description: "page, and nothing else" },
        address: { type: "string", description: "The address of the page, exactly as it was handed to you" },
        quote: {
          type: "string",
          description: "The words of the page that show it, copied word for word. At most 200 characters",
        },
      },
      required: ["kind", "address", "quote"],
      additionalProperties: false,
    },
  },
  required: ["does", "source"],
  additionalProperties: false,
};

const EXPECTED_STAGE = {
  type: "object",
  properties: {
    name: { type: "string", description: "A few words that name the stage. At most 100 characters" },
    ends: { type: "string", description: "What exists when the stage ends. At most 300 characters" },
    why: { type: "string", description: "Why the stage comes in this place. At most 200 characters" },
  },
  required: ["name", "ends", "why"],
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
        "The statements and the points that the unit carries out, each named by its letter and its place, counted from 1: b1 is the first of behaviour, d1 the first of decided. The why of the unit, its statements and what is taken for its points, a line each, are its request. Aim at 2000 characters: passing that refuses nothing, and 8000 is the most: an answer with a unit past the most is refused",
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
    asks: {
      type: "string",
      enum: ["project", "feature", "fix", "upkeep"],
      description:
        "What was asked: project for a whole product, feature for something that the project does not do yet, fix for something that it does wrong, upkeep for work that changes nothing of what it does",
    },
    understood: {
      type: "string",
      description:
        "One paragraph: what was asked and what it is for, as you read it. When the command says too little to work on, say that here, and answer no statement, no point, no improvement, no stage and no unit. At most 500 characters",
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
    improvements: {
      type: "array",
      description:
        "What could be better than what was asked, the most important first. Look for it always, also when the idea is already clear. Each stands beside what was asked: behaviour, decided and units carry out the idea as it was given. None when you found nothing better: say so in examined, and make none up. At most 5 improvements: an answer with more is refused",
      items: EXPECTED_IMPROVEMENT,
    },
    examined: {
      ...texts,
      description:
        "What you looked at that could have been better, and why it stays as it was asked, a sentence each. An answer with no improvement and nothing here is refused. At most 5 sentences of at most 200 characters each: an answer with more sentences is refused",
    },
    market: {
      type: "array",
      description:
        "How products and projects like this one do it, each shown by a page that was handed to you. Empty when none was. At most 8 entries: of more, the first are kept",
      items: EXPECTED_MARKET_ENTRY,
    },
    out: {
      ...texts,
      description:
        "What the work will not do, a sentence each. At most 10 sentences of at most 200 characters each",
    },
    stages: {
      type: "array",
      description:
        "The stages of a project that needs more than 8 units, in the order they are done. When there are stages, behaviour, decided, improvements and units are of the first alone. Empty for a project that needs no more units than that. Empty also for what is no project: an answer with stages there is refused. At most 8 stages: an answer with more is refused",
      items: EXPECTED_STAGE,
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
  required: [
    ...["asks", "understood", "said", "behaviour", "decided", "improvements", "examined", "market"],
    ...["out", "stages", "units", "unsettled"],
  ],
  additionalProperties: false,
};

describe("the answer of an interview as a model is told to hold it", () => {
  it("names every field and says every size", () => {
    expect(INTERVIEW_JSON_SCHEMA).toEqual(EXPECTED_ANSWER);
  });
});
