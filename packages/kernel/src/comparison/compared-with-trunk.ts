import { z } from "zod";
import { AskSchema, AttemptSchema, type CommitId, StepIndexSchema } from "../plan/plan.ts";
import {
  joinComparisons,
  type TrunkComparison,
  TrunkComparisonSchema,
  WhatEnteredTrunkSchema,
} from "./trunk-comparison.ts";

export type ComparedWithTrunk = {
  readonly upTo: readonly CommitId[];
  readonly unanswered: TrunkComparison;
};

export type MayBeComparedWithTrunk = { readonly comparedWithTrunk?: ComparedWithTrunk };

export const trunkComparisonEventSchemas = [
  z.object({ type: z.literal("TrunkCompared"), ...TrunkComparisonSchema.shape }),
  z.object({ type: z.literal("StepRunForTrunkGranted"), step: StepIndexSchema, attempt: AttemptSchema }),
] as const;

export const trunkComparisonCommandSchemas = [
  z.object({ type: z.literal("RecordTrunkCompared"), ...WhatEnteredTrunkSchema.shape }),
  z.object({ type: z.literal("ReportTrunkTouchesWork"), ask: AskSchema }),
] as const;

export type EventOfTrunkComparison = z.infer<(typeof trunkComparisonEventSchemas)[number]>;

export function isEventOfTrunkComparison(event: { readonly type: string }): event is EventOfTrunkComparison {
  return event.type === "TrunkCompared" || event.type === "StepRunForTrunkGranted";
}

type TrunkCompared = Extract<EventOfTrunkComparison, { type: "TrunkCompared" }>;

export function joinToWhatWasCompared(
  known: ComparedWithTrunk | undefined,
  { type: _type, ...compared }: TrunkCompared,
): ComparedWithTrunk {
  if (known === undefined) return { upTo: [compared.to], unanswered: compared };
  return {
    upTo: [...known.upTo, compared.to],
    unanswered: joinComparisons(known.unanswered, compared),
  };
}
