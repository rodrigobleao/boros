import {
  CommitIdSchema,
  InstantSchema,
  KINDS_OF_ISSUE_WORK,
  MAX_OWN_REQUEST_CHARS,
  type NoWorkToDo,
  SIZES_OF_ISSUE_WORK,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { oneLine } from "../shared/text.ts";

export const MAX_WORDS_OF_ISSUE_ANSWER_CHARS = 1_000;
export const MAX_QUOTE_OF_ISSUE_ANSWER_CHARS = 500;
export const MOST_STREAMS_HARMED = 50;
const FEWEST_PARTS = 2;
const FEWEST_CHOICES = 2;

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

const NoCaseSeenSchema = z.object({ kind: z.literal("no_case"), costOfOneCase: WordsOfAnswerSchema });

const StreamHarmedSchema = z.object({
  stream: StreamIdSchema.refine((name) => replaceLinesThatHoldKeys(name) === name, {
    message: "This is a key, and no name of a stream",
  }),
  event: z.number().int().positive(),
});
export type StreamHarmed = z.infer<typeof StreamHarmedSchema>;

const TroubleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("seen"),
    streams: z.array(StreamHarmedSchema).min(1).max(MOST_STREAMS_HARMED),
    where: WordsOfAnswerSchema,
  }),
  NoCaseSeenSchema,
]);

const TroubleOnceCountedInTimesSchema = z.object({
  kind: z.literal("seen"),
  times: z.number(),
  where: WordsOfAnswerSchema,
});

const TroubleRecordedSchema = z.union([TroubleSchema, TroubleOnceCountedInTimesSchema]);

const WorkOfIssueSchema = z.object({
  work: z.enum(KINDS_OF_ISSUE_WORK),
  flaw: ProofInFileSchema.optional(),
  trouble: TroubleSchema,
  files: z.array(z.object({ path: z.string(), isNew: z.boolean() })),
  size: z.enum(SIZES_OF_ISSUE_WORK),
});
export type WorkOfIssue = z.infer<typeof WorkOfIssueSchema>;

const DoneSchema = z.object({
  kind: z.literal("done"),
  commit: z.string(),
  points: z.array(PointShownSchema).min(1),
});

export const PartlyDoneSchema = DoneSchema.extend({
  kind: z.literal("partly_done"),
  missing: z.array(WordsOfAnswerSchema).min(1),
  left: WorkOfIssueSchema,
});
const PartlyDoneRecordedSchema = PartlyDoneSchema.partial({ left: true });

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
  left: WorkOfIssueSchema,
});
const TooLargeRecordedSchema = TooLargeSchema.partial({ left: true });

export const NeedsDecisionSchema = z.object({
  kind: z.literal("needs_decision"),
  question: WordsOfAnswerSchema,
  choices: z.array(WordsOfAnswerSchema).min(FEWEST_CHOICES),
  wouldChoose: WordsOfAnswerSchema,
});

export const RequestOfReaderSchema = z.string().trim().overwrite(replaceLinesThatHoldKeys).min(1);

const LengthOfRequestSchema = z.number().int().positive();

const WorkWorthDoingSchema = WorkOfIssueSchema.extend({
  kind: z.literal("worth_doing"),
  worth: WordsOfAnswerSchema,
  harm: WordsOfAnswerSchema.optional(),
  comesAfter: z.array(IssueNumberSchema),
});
const WorkWorthDoingRecordedSchema = WorkWorthDoingSchema.extend({ trouble: TroubleRecordedSchema });

export const SaidWorthDoingSchema = WorkWorthDoingSchema.extend({ request: RequestOfReaderSchema });

const WorthDoingRecordedSchema = z.union([
  WorkWorthDoingRecordedSchema.extend({
    request: RequestOfReaderSchema.max(MAX_OWN_REQUEST_CHARS),
    requestTooLong: z.never().optional(),
  }),
  WorkWorthDoingRecordedSchema.extend({
    request: z.never().optional(),
    requestTooLong: z.object({ chars: LengthOfRequestSchema, limit: LengthOfRequestSchema }),
  }),
]);

const NotKnownSchema = z.object({ kind: z.literal("not_known"), why: z.string() });

export const IssueAnswerSchema = z.union([
  z.discriminatedUnion("kind", [
    DoneSchema,
    PartlyDoneRecordedSchema,
    SameAsSchema,
    OutOfDateSchema,
    TooLargeRecordedSchema,
    NeedsDecisionSchema,
    NotKnownSchema,
  ]),
  WorthDoingRecordedSchema,
]);
export type IssueAnswer = z.infer<typeof IssueAnswerSchema>;

export type WorkSaidOfIssue =
  | { readonly kind: "said"; readonly work: WorkOfIssue }
  | NoWorkToDo
  | { readonly kind: "not_known" }
  | { readonly kind: "written_before_it_was_asked" };

export function findWorkOfAnswer(answer: IssueAnswer): WorkSaidOfIssue {
  switch (answer.kind) {
    case "worth_doing": {
      const { work, flaw, trouble, files, size } = answer;
      if ("times" in trouble) return { kind: "written_before_it_was_asked" };
      return { kind: "said", work: { work, flaw, trouble, files, size } };
    }
    case "partly_done":
    case "too_large":
      return answer.left === undefined
        ? { kind: "written_before_it_was_asked" }
        : { kind: "said", work: answer.left };
    case "same_as":
      return { kind: "no_work_to_do", said: answer.kind, sameAs: answer.issue };
    case "done":
    case "out_of_date":
    case "needs_decision":
      return { kind: "no_work_to_do", said: answer.kind };
    case "not_known":
      return { kind: "not_known" };
  }
}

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
