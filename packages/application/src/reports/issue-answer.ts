import { CommitIdSchema, InstantSchema, MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import { z } from "zod";
import { cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { oneLine } from "../shared/text.ts";

export const MAX_WORDS_OF_ISSUE_ANSWER_CHARS = 1_000;
export const MAX_QUOTE_OF_ISSUE_ANSWER_CHARS = 500;
const FEWEST_PARTS = 2;
const FEWEST_CHOICES = 2;

export const KINDS_OF_ISSUE_WORK = ["defect", "improvement", "clean_up"] as const;
export const SIZES_OF_ISSUE_WORK = ["small", "medium", "large"] as const;

export const NOT_READABLE_BY_THIS_BOROS = "A newer boros wrote this answer, and this one cannot read it.";

export const WordsOfAnswerSchema = z
  .string()
  .trim()
  .min(1)
  .overwrite((text) => cutAgentWordsWithoutKeys(text, MAX_WORDS_OF_ISSUE_ANSWER_CHARS));

const IssueNumberSchema = z.number().int().positive();

export const ProofInFileSchema = z.object({
  file: z.string(),
  quote: z
    .string()
    .overwrite((quote) => replaceLinesThatHoldKeys(oneLine(quote)).slice(0, MAX_QUOTE_OF_ISSUE_ANSWER_CHARS)),
});
export type ProofInFile = z.infer<typeof ProofInFileSchema>;

const PointShownSchema = z.object({ point: WordsOfAnswerSchema, proof: ProofInFileSchema });
export type PointShown = z.infer<typeof PointShownSchema>;

const DoneSchema = z.object({
  kind: z.literal("done"),
  commit: z.string(),
  points: z.array(PointShownSchema).min(1),
});

export const PartlyDoneSchema = DoneSchema.extend({
  kind: z.literal("partly_done"),
  missing: z.array(WordsOfAnswerSchema).min(1),
});

export const SameAsSchema = z.object({
  kind: z.literal("same_as"),
  issue: IssueNumberSchema,
  adds: WordsOfAnswerSchema.optional(),
});

export const OutOfDateSchema = z.object({
  kind: z.literal("out_of_date"),
  changed: WordsOfAnswerSchema,
  proof: z.discriminatedUnion("kind", [
    ProofInFileSchema.extend({ kind: z.literal("file") }),
    z.object({ kind: z.literal("commit"), commit: z.string() }),
  ]),
});

export const TooLargeSchema = z.object({
  kind: z.literal("too_large"),
  parts: z
    .array(z.object({ title: WordsOfAnswerSchema, trueWhenDone: WordsOfAnswerSchema }))
    .min(FEWEST_PARTS),
});

export const NeedsDecisionSchema = z.object({
  kind: z.literal("needs_decision"),
  question: WordsOfAnswerSchema,
  choices: z.array(WordsOfAnswerSchema).min(FEWEST_CHOICES),
  wouldChoose: WordsOfAnswerSchema,
});

export const RequestOfReaderSchema = z.string().trim().overwrite(replaceLinesThatHoldKeys).min(1);

const LengthOfRequestSchema = z.number().int().positive();

const WorkWorthDoingSchema = z.object({
  kind: z.literal("worth_doing"),
  work: z.enum(KINDS_OF_ISSUE_WORK),
  worth: WordsOfAnswerSchema,
  trouble: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("seen"), times: z.number().int().positive(), where: WordsOfAnswerSchema }),
    z.object({ kind: z.literal("no_case"), costOfOneCase: WordsOfAnswerSchema }),
  ]),
  harm: WordsOfAnswerSchema.optional(),
  comesAfter: z.array(IssueNumberSchema),
  files: z.array(z.object({ path: z.string(), isNew: z.boolean() })),
  size: z.enum(SIZES_OF_ISSUE_WORK),
});

export const SaidWorthDoingSchema = WorkWorthDoingSchema.extend({ request: RequestOfReaderSchema });

const WorthDoingSchema = z.union([
  WorkWorthDoingSchema.extend({
    request: RequestOfReaderSchema.max(MAX_OWN_REQUEST_CHARS),
    requestTooLong: z.never().optional(),
  }),
  WorkWorthDoingSchema.extend({
    request: z.never().optional(),
    requestTooLong: z.object({ chars: LengthOfRequestSchema, limit: LengthOfRequestSchema }),
  }),
]);

const NotKnownSchema = z.object({ kind: z.literal("not_known"), why: z.string() });

export const IssueAnswerSchema = z.union([
  z.discriminatedUnion("kind", [
    DoneSchema,
    PartlyDoneSchema,
    SameAsSchema,
    OutOfDateSchema,
    TooLargeSchema,
    NeedsDecisionSchema,
    NotKnownSchema,
  ]),
  WorthDoingSchema,
]);
export type IssueAnswer = z.infer<typeof IssueAnswerSchema>;

export const SuggestionOfReaderSchema = z.object({ better: WordsOfAnswerSchema, why: WordsOfAnswerSchema });

export const IssueAskedSchema = z.object({
  number: IssueNumberSchema,
  title: z.string(),
  page: z.string().optional(),
  changedAt: InstantSchema,
  digest: z.string(),
});
export type IssueAsked = z.infer<typeof IssueAskedSchema>;

const IssueReadSchema = IssueAskedSchema.extend({
  answer: IssueAnswerSchema.catch({ kind: "not_known", why: NOT_READABLE_BY_THIS_BOROS }),
  suggestion: SuggestionOfReaderSchema.optional(),
});
export type IssueRead = z.infer<typeof IssueReadSchema>;

const fieldsOfEveryRound = { round: z.string() };

export const IssuesReadingSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("asked"),
    ...fieldsOfEveryRound,
    commit: CommitIdSchema,
    issues: z.array(IssueAskedSchema),
  }),
  z.object({
    kind: z.literal("read"),
    ...fieldsOfEveryRound,
    commit: CommitIdSchema,
    issues: z.array(IssueReadSchema),
  }),
  z.object({
    kind: z.literal("put_off"),
    ...fieldsOfEveryRound,
    until: InstantSchema,
    why: z.string(),
  }),
  z.object({
    kind: z.literal("unchanged"),
    issues: z.array(IssueAskedSchema.pick({ number: true, changedAt: true })),
  }),
  z.object({
    kind: z.literal("closed"),
    issues: z.array(IssueAskedSchema.pick({ number: true })),
  }),
]);
export type IssuesReading = z.infer<typeof IssuesReadingSchema>;
export type IssuesAsked = Extract<IssuesReading, { readonly kind: "asked" }>;
