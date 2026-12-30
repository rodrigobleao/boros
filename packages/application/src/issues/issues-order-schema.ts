import {
  ANSWERS_WITH_NO_WORK_TO_DO,
  type IssueInOrder,
  type IssueKeptOut,
  type IssueOrderWeights,
  IssueOrderWeightsSchema,
  KINDS_OF_ISSUE_WORK,
  LABELS_OF_PLACE,
  type PointsOfIssue,
  SIZES_OF_ISSUE_WORK,
  StreamIdSchema,
  type WhyIssueIsKeptOut,
} from "@boros/kernel";
import { z } from "zod";

export type ToldOfIssue = {
  readonly title: string;
  readonly page?: string | undefined;
  readonly afterNotPlanned: readonly string[];
};

export type StateOfOrder =
  | { readonly kind: "made" }
  | { readonly kind: "not_asked" }
  | { readonly kind: "not_made"; readonly why: string };

export type OpenIssuesInOrder = {
  readonly state: StateOfOrder;
  readonly order: readonly (IssueInOrder & ToldOfIssue & { readonly place: number })[];
  readonly keptOut: readonly (IssueKeptOut & ToldOfIssue)[];
  readonly troubles: readonly string[];
  readonly weights: IssueOrderWeights;
};

const count = z.number().int().nonnegative();
const countedFromOne = z.number().int().positive();

const StateOfOrderSchema: z.ZodType<StateOfOrder> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("made") }),
  z.object({ kind: z.literal("not_asked") }),
  z.object({ kind: z.literal("not_made"), why: z.string() }),
]);

const PointsOfIssueSchema: z.ZodType<PointsOfIssue> = z.object({
  points: z.number(),
  ofWork: z.number(),
  ofStreamsHarmed: z.number(),
  ofIssuesLetGoOn: z.number(),
  ofWeeksOpen: z.number(),
  dividedBy: z.number(),
  counted: z.object({
    kind: z.enum(KINDS_OF_ISSUE_WORK),
    size: z.enum(SIZES_OF_ISSUE_WORK),
    streamsHarmed: count,
    issuesLetGoOn: count,
    weeksOpen: count,
  }),
  inheritedFrom: countedFromOne.optional(),
});

const WhyIssueIsKeptOutSchema: z.ZodType<WhyIssueIsKeptOut> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("no_answer_stands") }),
  z.object({
    kind: z.literal("no_work_to_do"),
    said: z.enum(ANSWERS_WITH_NO_WORK_TO_DO),
    sameAs: countedFromOne.optional(),
  }),
  z.object({ kind: z.literal("blocked"), by: z.array(countedFromOne) }),
  z.object({ kind: z.literal("blocked_by_unlabelled"), by: z.array(z.string()) }),
  z.object({ kind: z.literal("in_circle"), of: z.array(countedFromOne) }),
  z.object({ kind: z.literal("files_in_common"), stream: StreamIdSchema, files: z.array(z.string()) }),
]);

const fieldsOfEveryIssue = {
  number: countedFromOne,
  title: z.string(),
  page: z.string().optional(),
  afterNotPlanned: z.array(z.string()),
};

export const OpenIssuesInOrderSchema: z.ZodType<OpenIssuesInOrder> = z.object({
  state: StateOfOrderSchema,
  order: z.array(
    z.object({
      place: countedFromOne,
      ...fieldsOfEveryIssue,
      placedBy: z.enum(LABELS_OF_PLACE).optional(),
      points: PointsOfIssueSchema,
    }),
  ),
  keptOut: z.array(
    z.object({
      ...fieldsOfEveryIssue,
      points: PointsOfIssueSchema.optional(),
      why: z.array(WhyIssueIsKeptOutSchema),
    }),
  ),
  troubles: z.array(z.string()),
  weights: IssueOrderWeightsSchema,
});
