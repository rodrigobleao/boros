import { MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import {
  COSTS_OF_CHANGE_AS_SHOWN,
  KINDS_OF_WORK_ASKED,
  MAX_EXAMINED_SENTENCE_CHARS,
  MAX_EXAMINED_SENTENCES,
  MAX_IMPROVEMENTS,
  MAX_MARKET_ENTRIES,
  MAX_OUT_SENTENCE_CHARS,
  MAX_OUT_SENTENCES,
  MAX_POINT_CHARS,
  MAX_POINT_REASON_CHARS,
  MAX_POINT_TAKEN_CHARS,
  MAX_POINTS,
  MAX_SAID_SENTENCE_CHARS,
  MAX_SAID_SENTENCES,
  MAX_STAGE_ENDS_CHARS,
  MAX_STAGE_NAME_CHARS,
  MAX_STAGE_WHY_CHARS,
  MAX_STAGES,
  MAX_STATEMENT_CHARS,
  MAX_STATEMENTS,
  MAX_UNDERSTOOD_CHARS,
  MAX_UNIT_WHY_CHARS,
  MAX_UNITS,
  MAX_UNSETTLED,
  MAX_UNSETTLED_TAKEN_CHARS,
  MAX_UNSETTLED_WHAT_CHARS,
  MAX_UNSETTLED_WHY_CHARS,
  POINT_ID_LETTER,
  STATEMENT_ID_LETTER,
} from "./interview-answer.ts";
import {
  IMPROVEMENT_JSON_SCHEMA,
  MARKET_JSON_SCHEMA,
  SOURCE_JSON_SCHEMA,
} from "./interview-improvement-json-schema.ts";

const POINT_JSON_SCHEMA = {
  type: "object",
  properties: {
    point: {
      type: "string",
      description: `What the command left open. At most ${MAX_POINT_CHARS} characters`,
    },
    taken: {
      type: "string",
      description: `What is taken. It must be understood without its point: of all that is said here, only this reaches whoever does the work. At most ${MAX_POINT_TAKEN_CHARS} characters`,
    },
    reason: {
      type: "string",
      description: `Why this is taken and not something else. At most ${MAX_POINT_REASON_CHARS} characters`,
    },
    source: SOURCE_JSON_SCHEMA,
    change: {
      type: "string",
      enum: COSTS_OF_CHANGE_AS_SHOWN,
      description: "What it costs to take something else later. one-way when it cannot be taken back",
    },
  },
  required: ["point", "taken", "reason", "source", "change"],
  additionalProperties: false,
} as const;

const STAGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: `A few words that name the stage. At most ${MAX_STAGE_NAME_CHARS} characters`,
    },
    ends: {
      type: "string",
      description: `What exists when the stage ends. At most ${MAX_STAGE_ENDS_CHARS} characters`,
    },
    why: {
      type: "string",
      description: `Why the stage comes in this place. At most ${MAX_STAGE_WHY_CHARS} characters`,
    },
  },
  required: ["name", "ends", "why"],
  additionalProperties: false,
} as const;

const UNIT_JSON_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Two to four words that name the unit, in lower case, joined by dashes",
    },
    why: {
      type: "string",
      description: `What the unit is for. It opens the request that the unit becomes. At most ${MAX_UNIT_WHY_CHARS} characters`,
    },
    holds: {
      type: "array",
      description: `The statements and the points that the unit carries out, each named by its letter and its place, counted from 1: ${STATEMENT_ID_LETTER}1 is the first of behaviour, ${POINT_ID_LETTER}1 the first of decided. The why of the unit, its statements and what is taken for its points, a line each, have at most ${MAX_OWN_REQUEST_CHARS} characters together: an answer with a longer unit is refused`,
      items: { type: "string" },
    },
    after: {
      type: "array",
      description:
        "What has to be done before the unit: names of other units of this answer, or of streams of the project. Empty when nothing has to",
      items: { type: "string" },
    },
  },
  required: ["name", "why", "holds", "after"],
  additionalProperties: false,
} as const;

const UNSETTLED_JSON_SCHEMA = {
  type: "object",
  properties: {
    what: {
      type: "string",
      description: `What could not be settled. At most ${MAX_UNSETTLED_WHAT_CHARS} characters`,
    },
    why: {
      type: "string",
      description: `Why it could not be settled. At most ${MAX_UNSETTLED_WHY_CHARS} characters`,
    },
    taken: {
      type: "string",
      description: `What the work does meanwhile. At most ${MAX_UNSETTLED_TAKEN_CHARS} characters`,
    },
  },
  required: ["what", "why", "taken"],
  additionalProperties: false,
} as const;

export const INTERVIEW_JSON_SCHEMA = {
  type: "object",
  properties: {
    asks: {
      type: "string",
      enum: KINDS_OF_WORK_ASKED,
      description:
        "What was asked: project for a whole product, feature for something that the project does not do yet, fix for something that it does wrong, upkeep for work that changes nothing of what it does",
    },
    understood: {
      type: "string",
      description: `One paragraph: what was asked and what it is for, as you read it. When the command says too little to work on, say that here, and answer no statement, no point, no improvement, no stage and no unit. At most ${MAX_UNDERSTOOD_CHARS} characters`,
    },
    said: {
      type: "array",
      description: `What the command itself settled, a sentence each, and nothing that you chose. At most ${MAX_SAID_SENTENCES} sentences of at most ${MAX_SAID_SENTENCE_CHARS} characters each`,
      items: { type: "string" },
    },
    behaviour: {
      type: "array",
      description: `The whole behaviour of what was asked, one statement each, as a test could check it: in which case, what happens, what is seen. At most ${MAX_STATEMENTS} statements of at most ${MAX_STATEMENT_CHARS} characters each: an answer with more statements is refused`,
      items: { type: "string" },
    },
    decided: {
      type: "array",
      description: `Each point that the command left open, already decided. At most ${MAX_POINTS} points: an answer with more is refused`,
      items: POINT_JSON_SCHEMA,
    },
    improvements: {
      type: "array",
      description: `What could be better than what was asked, the most important first. Look for it always, also when the idea is already clear. Each stands beside what was asked: behaviour, decided and units carry out the idea as it was given. None when you found nothing better: say so in examined, and make none up. At most ${MAX_IMPROVEMENTS} improvements: an answer with more is refused`,
      items: IMPROVEMENT_JSON_SCHEMA,
    },
    examined: {
      type: "array",
      description: `What you looked at that could have been better, and why it stays as it was asked, a sentence each. An answer with no improvement and nothing here is refused. At most ${MAX_EXAMINED_SENTENCES} sentences of at most ${MAX_EXAMINED_SENTENCE_CHARS} characters each: an answer with more sentences is refused`,
      items: { type: "string" },
    },
    market: {
      type: "array",
      description: `How products and projects like this one do it, each shown by a page that was handed to you. Empty when none was. At most ${MAX_MARKET_ENTRIES} entries: of more, the first are kept`,
      items: MARKET_JSON_SCHEMA,
    },
    out: {
      type: "array",
      description: `What the work will not do, a sentence each. At most ${MAX_OUT_SENTENCES} sentences of at most ${MAX_OUT_SENTENCE_CHARS} characters each`,
      items: { type: "string" },
    },
    stages: {
      type: "array",
      description: `The stages of a project that needs more than ${MAX_UNITS} units, in the order they are done. When there are stages, behaviour, decided, improvements and units are of the first alone. Empty for a project that needs no more units than that. Empty also for what is no project: an answer with stages there is refused. At most ${MAX_STAGES} stages: an answer with more is refused`,
      items: STAGE_JSON_SCHEMA,
    },
    units: {
      type: "array",
      description: `The work, cut into units that each become a request of their own. None when the command says too little to work on. At most ${MAX_UNITS} units: an answer with more is refused`,
      items: UNIT_JSON_SCHEMA,
    },
    unsettled: {
      type: "array",
      description: `What could not be settled by reading the project. Empty when everything was. At most ${MAX_UNSETTLED} entries: an answer with more is refused`,
      items: UNSETTLED_JSON_SCHEMA,
    },
  },
  required: [
    "asks",
    "understood",
    "said",
    "behaviour",
    "decided",
    "improvements",
    "examined",
    "market",
    "out",
    "stages",
    "units",
    "unsettled",
  ],
  additionalProperties: false,
} as const;
