import { z } from "zod";
import {
  KINDS_OF_ISSUE_WORK,
  NeedsDecisionSchema,
  OutOfDateSchema,
  PartlyDoneSchema,
  ProofInFileSchema,
  RequestOfReaderSchema,
  SaidWorthDoingSchema,
  SameAsSchema,
  SIZES_OF_ISSUE_WORK,
  SuggestionOfReaderSchema,
  TooLargeSchema,
  WordsOfAnswerSchema,
} from "../reports/issue-answer.ts";
import { HOW_LONG_A_REQUEST_IS } from "../shared/text.ts";

const SaidDoneSchema = z.object({
  kind: z.literal("done"),
  commit: z.string(),
  points: z.array(z.object({ point: WordsOfAnswerSchema, proof: ProofInFileSchema.optional() })),
});

const SaidOfIssueSchema = z.discriminatedUnion("kind", [
  SaidDoneSchema,
  PartlyDoneSchema,
  SameAsSchema,
  OutOfDateSchema,
  TooLargeSchema,
  NeedsDecisionSchema,
  SaidWorthDoingSchema,
]);
export type SaidOfIssue = z.infer<typeof SaidOfIssueSchema>;

export const IssueSaidSchema = z.object({
  answer: SaidOfIssueSchema,
  suggestion: SuggestionOfReaderSchema.optional(),
});

export const IssuesSaidSchema = z.object({
  issues: z.array(z.looseObject({ number: z.number() })),
});
export type IssuesSaid = z.infer<typeof IssuesSaidSchema>;

export const RequestSaidSchema = z.object({ request: RequestOfReaderSchema });

type JsonSchema = Readonly<Record<string, unknown>>;

function describeText(description: string): JsonSchema {
  return { type: "string", description };
}

function describeList(description: string, items: JsonSchema): JsonSchema {
  return { type: "array", description, items };
}

function describeObject(
  properties: Readonly<Record<string, JsonSchema>>,
  optional: readonly string[] = [],
): JsonSchema {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return { type: "object", properties, required, additionalProperties: false };
}

function describeKind(
  kind: string,
  properties: Readonly<Record<string, JsonSchema>>,
  optional: readonly string[] = [],
): JsonSchema {
  return describeObject({ kind: { type: "string", enum: [kind] }, ...properties }, optional);
}

const FILE = describeText("The path of the file, from the top of the repository");
const QUOTE = describeText(
  "A short piece of that file, copied word for word from the commit that you read. When it is not there the whole answer is dropped",
);
const PROOF = describeObject({ file: FILE, quote: QUOTE });
const COMMIT = describeText("The id of the commit of the trunk that did it");
const POINT = describeText("One thing that the issue asks, in a sentence");

const DONE = describeKind("done", {
  commit: COMMIT,
  points: describeList(
    "Each thing that the issue asks, all of them, with what shows that it is there. Leave the proof out of one that nothing shows: the issue is then partly done",
    describeObject({ point: POINT, proof: PROOF }, ["proof"]),
  ),
});

const PARTLY_DONE = describeKind("partly_done", {
  commit: COMMIT,
  points: describeList(
    "Each thing that is there, with what shows it",
    describeObject({ point: POINT, proof: PROOF }),
  ),
  missing: describeList("What is missing, one entry for each thing", describeText("One sentence")),
});

const SAME_AS = describeKind(
  "same_as",
  {
    issue: { type: "integer", description: "The number of the other open issue" },
    adds: describeText("What this issue adds to the other one. Leave it out when it adds nothing"),
  },
  ["adds"],
);

const OUT_OF_DATE = describeKind("out_of_date", {
  changed: describeText("What changed since the issue was written"),
  proof: {
    description: "What shows the change: a file with a quote, or a commit of the trunk",
    anyOf: [
      describeKind("file", { file: FILE, quote: QUOTE }),
      describeKind("commit", { commit: describeText("The id of the commit of the trunk") }),
    ],
  },
});

const TOO_LARGE = describeKind("too_large", {
  parts: describeList(
    "How to divide it: two parts at least, each of which can enter the trunk alone",
    describeObject({
      title: describeText("The title of the part"),
      trueWhenDone: describeText("What is true when the part is done"),
    }),
  ),
});

const NEEDS_DECISION = describeKind("needs_decision", {
  question: describeText("What the owner has to decide"),
  choices: describeList(
    "What can be chosen, two choices at least",
    describeText("One choice, and what follows from it"),
  ),
  wouldChoose: describeText("What you would choose, and why"),
});

const TROUBLE: JsonSchema = {
  description:
    "How often the trouble that the issue is about showed in the log or in the history of the trunk",
  anyOf: [
    describeKind("seen", {
      times: { type: "integer", description: "How many times it showed" },
      where: describeText("Where you saw it, and over how long"),
    }),
    describeKind("no_case", { costOfOneCase: describeText("What one case would cost") }),
  ],
};

const REQUEST = describeText(
  `The issue written again as a request that boros can carry out, ending with the reference to the issue, as Refs #12. ${HOW_LONG_A_REQUEST_IS}, the reference counted`,
);

const WORTH_DOING = describeKind(
  "worth_doing",
  {
    work: { type: "string", enum: KINDS_OF_ISSUE_WORK },
    worth: describeText("What it is worth, in one or two sentences"),
    trouble: TROUBLE,
    harm: describeText("The harm of carrying it out as it is written. Leave it out when there is none"),
    comesAfter: describeList("The numbers of the open issues that have to be done first", {
      type: "integer",
    }),
    files: describeList(
      "The files that the work would touch",
      describeObject({
        path: FILE,
        isNew: {
          type: "boolean",
          description: "Whether the work would make the file, which is not there yet",
        },
      }),
    ),
    size: { type: "string", enum: SIZES_OF_ISSUE_WORK },
    request: REQUEST,
  },
  ["harm"],
);

export const ISSUES_JSON_SCHEMA: JsonSchema = describeObject({
  issues: describeList(
    "One entry for each issue that you were given to read",
    describeObject(
      {
        number: { type: "integer", description: "The number of the issue" },
        answer: {
          description: "What you found of the issue, as one of these kinds",
          anyOf: [DONE, PARTLY_DONE, SAME_AS, OUT_OF_DATE, TOO_LARGE, NEEDS_DECISION, WORTH_DOING],
        },
        suggestion: describeObject({
          better: describeText("A better way than the one that the issue asks for"),
          why: describeText("Why it is better"),
        }),
      },
      ["suggestion"],
    ),
  ),
});

export const REQUESTS_JSON_SCHEMA: JsonSchema = describeObject({
  issues: describeList(
    "One entry for each issue whose request was too long",
    describeObject({
      number: { type: "integer", description: "The number of the issue" },
      request: REQUEST,
    }),
  ),
});
