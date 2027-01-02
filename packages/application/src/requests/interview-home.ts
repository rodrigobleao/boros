import {
  CommitIdSchema,
  EffectIdSchema,
  ID_MAX_CHARS,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  RouteSchema,
  RunUsageSchema,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { Awaitable, Origin } from "../ports.ts";
import {
  COSTS_OF_CHANGE_AS_SHOWN,
  type InterviewPageSource,
  type InterviewSource,
  KINDS_OF_WORK_ASKED,
} from "./interview-answer.ts";
import type { InterviewCheck } from "./interview-checks.ts";
import type { GuessedCostOfUnits } from "./interview-cost.ts";
import type {
  FittedInterviewAnswer,
  InterviewImprovement,
  InterviewMarketEntry,
  InterviewPoint,
  InterviewStage,
  InterviewStatement,
  InterviewUnit,
} from "./interview-fitting.ts";
import type { ResearchFinding } from "./research-answer.ts";

type SchemaOfEachField<Kept> = { readonly [Field in keyof Kept]-?: z.ZodType<Kept[Field]> };

type PassedInterviewCheck = Extract<InterviewCheck, { readonly kind: "passed" }>;
type SourceInProject = Extract<InterviewSource, { readonly kind: "code" | "rule" }>;

const KeptTextsSchema = z.array(z.string()).readonly();

const KeptPageSourceSchema = z.object({
  kind: z.literal("page"),
  address: z.string(),
  quote: z.string(),
} satisfies SchemaOfEachField<InterviewPageSource>);

const KeptSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["code", "rule"]),
    path: z.string(),
    line: z.number().optional(),
    quote: z.string(),
  } satisfies SchemaOfEachField<SourceInProject>),
  KeptPageSourceSchema,
  z.object({ kind: z.literal("judgment") }),
]);

const KeptStatementSchema = z.object({
  id: z.string(),
  statement: z.string(),
} satisfies SchemaOfEachField<InterviewStatement>);

const KeptPointSchema = z.object({
  id: z.string(),
  point: z.string(),
  taken: z.string(),
  reason: z.string(),
  source: KeptSourceSchema,
  change: z.enum(COSTS_OF_CHANGE_AS_SHOWN),
} satisfies SchemaOfEachField<InterviewPoint>);

const KeptImprovementSchema = z.object({
  id: z.string(),
  asked: z.string(),
  better: z.string(),
  reason: z.string(),
  source: KeptSourceSchema,
  cost: z.string(),
  replaces: z.array(z.string()),
  statements: z.array(z.string()),
  unit: z.string().optional(),
} satisfies SchemaOfEachField<InterviewImprovement>);

const KeptMarketEntrySchema = z.object({
  id: z.string(),
  does: z.string(),
  source: KeptPageSourceSchema,
} satisfies SchemaOfEachField<InterviewMarketEntry>);

const KeptStageSchema = z.object({
  id: z.string(),
  name: z.string(),
  ends: z.string(),
  why: z.string(),
} satisfies SchemaOfEachField<InterviewStage>);

const KeptUnitSchema = z.object({
  name: z.string(),
  why: z.string(),
  holds: z.array(z.string()),
  after: z.array(z.string()),
} satisfies SchemaOfEachField<InterviewUnit>);

const KeptUnsettledSchema = z.object({
  what: z.string(),
  why: z.string(),
  taken: z.string(),
} satisfies SchemaOfEachField<FittedInterviewAnswer["unsettled"][number]>);

const KeptCheckedAnswerSchema = z.object({
  asks: z.enum(KINDS_OF_WORK_ASKED),
  understood: z.string(),
  said: KeptTextsSchema,
  behaviour: z.array(KeptStatementSchema).readonly(),
  decided: z.array(KeptPointSchema).readonly(),
  improvements: z.array(KeptImprovementSchema).readonly(),
  examined: KeptTextsSchema,
  market: z.array(KeptMarketEntrySchema).readonly(),
  out: KeptTextsSchema,
  stages: z.array(KeptStageSchema).readonly(),
  units: z.array(KeptUnitSchema).readonly(),
  unsettled: z.array(KeptUnsettledSchema).readonly(),
  cutFields: KeptTextsSchema,
} satisfies SchemaOfEachField<FittedInterviewAnswer>);

const KeptCheckSchema = z.object({
  kind: z.literal("passed"),
  answer: KeptCheckedAnswerSchema,
  pointsWithSourceNotFound: KeptTextsSchema,
  improvementsWithSourceNotFound: KeptTextsSchema,
  marketEntriesNotFound: z.number(),
  unitsWithManyPoints: KeptTextsSchema,
} satisfies SchemaOfEachField<PassedInterviewCheck>);

const KeptFindingSchema = z.object({
  claim: z.string(),
  address: z.string(),
  quote: z.string(),
} satisfies SchemaOfEachField<ResearchFinding>);

const KeptResearchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("made"),
    questionsThatLeft: KeptTextsSchema,
    findings: z.array(KeptFindingSchema).readonly(),
  }),
]);

const KeptExpectedCostSchema = z.object({
  costMicroUsd: z.number(),
  mergedStreams: z.number(),
} satisfies SchemaOfEachField<GuessedCostOfUnits>);

export const InterviewIdSchema = z.string().min(1).max(ID_MAX_CHARS).brand<"InterviewId">();
export type InterviewId = z.infer<typeof InterviewIdSchema>;

const keptOfInterview = {
  organization: OrganizationIdSchema,
  project: ProjectIdSchema,
  interview: InterviewIdSchema,
  keptAt: InstantSchema,
};

const InterviewRunEntrySchema = z
  .object({ kind: z.literal("run"), ...keptOfInterview, run: EffectIdSchema, usage: RunUsageSchema })
  .readonly();
export type InterviewRunEntry = z.infer<typeof InterviewRunEntrySchema>;

const InterviewAnswerEntrySchema = z
  .object({
    kind: z.literal("answer"),
    ...keptOfInterview,
    commandAsTyped: z.string(),
    checked: KeptCheckSchema,
    shown: z.string(),
    commitRead: CommitIdSchema,
    route: RouteSchema,
    expectedCost: KeptExpectedCostSchema.optional(),
    research: KeptResearchSchema,
    goesOnFrom: z
      .object({ kind: z.enum(["correction", "next_stage"]), answer: InterviewIdSchema })
      .optional(),
  })
  .readonly();
export type InterviewAnswerEntry = z.infer<typeof InterviewAnswerEntrySchema>;

const InterviewAcceptanceEntrySchema = z
  .object({
    kind: z.literal("acceptance"),
    ...keptOfInterview,
    improvementsTaken: KeptTextsSchema,
    wordsForPoints: z.array(z.object({ point: z.string(), words: z.string() })).readonly(),
    unitsDropped: KeptTextsSchema,
    autonomy: z.object({
      ofEveryUnit: TierSchema.optional(),
      ofUnits: z.array(z.object({ unit: z.string(), tier: TierSchema })).readonly(),
    }),
  })
  .readonly();
export type InterviewAcceptanceEntry = z.infer<typeof InterviewAcceptanceEntrySchema>;

export type InterviewEntry = InterviewRunEntry | InterviewAnswerEntry | InterviewAcceptanceEntry;

export type InterviewAcceptanceRead =
  | { readonly kind: "none" }
  | { readonly kind: "readable"; readonly acceptance: InterviewAcceptanceEntry }
  | { readonly kind: "unreadable" };

export type InterviewRead =
  | { readonly kind: "none" }
  | { readonly kind: "unanswered"; readonly runs: readonly InterviewRunEntry[] }
  | { readonly kind: "unreadable"; readonly runs: readonly InterviewRunEntry[] }
  | {
      readonly kind: "readable";
      readonly answer: InterviewAnswerEntry;
      readonly acceptance: InterviewAcceptanceRead;
      readonly runs: readonly InterviewRunEntry[];
    };

export interface InterviewKeeper {
  keepInterviewEntry(entry: InterviewEntry): Awaitable<void>;
  interviewOf(origin: Origin, interview: InterviewId): Awaitable<InterviewRead>;
  runsOfInterviews(origin: Origin): Awaitable<InterviewRunEntry[]>;
}

export type InterviewEntryAsStored = { readonly kind: string; readonly body: unknown };

export function nameInterviewEntryInProject(entry: InterviewEntry): string {
  switch (entry.kind) {
    case "run":
      return entry.run;
    case "answer":
    case "acceptance":
      return entry.interview;
  }
}

export function readInterviewRun(body: unknown): InterviewRunEntry[] {
  const run = InterviewRunEntrySchema.safeParse(body);
  return run.success ? [run.data] : [];
}

function findBodiesOfKind(
  entries: readonly InterviewEntryAsStored[],
  kind: InterviewEntry["kind"],
): unknown[] {
  return entries.filter((entry) => entry.kind === kind).map(({ body }) => body);
}

function readInterviewAcceptance(bodies: readonly unknown[]): InterviewAcceptanceRead {
  if (bodies.length === 0) return { kind: "none" };
  const acceptance = InterviewAcceptanceEntrySchema.safeParse(bodies[0]);
  return acceptance.success ? { kind: "readable", acceptance: acceptance.data } : { kind: "unreadable" };
}

export function readInterviewFromEntries(entries: readonly InterviewEntryAsStored[]): InterviewRead {
  if (entries.length === 0) return { kind: "none" };
  const runs = findBodiesOfKind(entries, "run").flatMap(readInterviewRun);
  const answers = findBodiesOfKind(entries, "answer");
  if (answers.length === 0) return { kind: "unanswered", runs };
  const answer = InterviewAnswerEntrySchema.safeParse(answers[0]);
  if (!answer.success) return { kind: "unreadable", runs };
  const acceptance = readInterviewAcceptance(findBodiesOfKind(entries, "acceptance"));
  return { kind: "readable", answer: answer.data, acceptance, runs };
}
