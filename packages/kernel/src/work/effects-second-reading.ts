import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import type { Wanted } from "./effects.ts";
import { fitPlanForReview, ReviewedStepSchema } from "./effects-review.ts";
import { AskSchema, AssumptionsSchema, CommitIdSchema, IntentSchema } from "./plan.ts";
import { TierSchema } from "./risk.ts";
import { FindingsSchema, RouteSchema } from "./run.ts";
import { isWaitingForSecondReading, type MergedAndReadAgain, type MergedWithDefects } from "./state.ts";

export const ReadMergedChangeSchema = z.object({
  kind: z.literal("ReadMergedChange"),
  ask: AskSchema,
  head: CommitIdSchema,
  commit: CommitIdSchema,
  tier: TierSchema,
  route: RouteSchema,
  intent: IntentSchema,
  steps: z.array(ReviewedStepSchema),
  assumptions: AssumptionsSchema,
  notBefore: InstantSchema.optional(),
});

export const ReportDefectsSchema = z.object({
  kind: z.literal("ReportDefects"),
  ask: AskSchema,
  commit: CommitIdSchema,
  tier: TierSchema,
  readBy: RouteSchema,
  findings: FindingsSchema,
});

function secondReadingWantedBy({ commit, hold, secondReading }: MergedAndReadAgain): Wanted {
  const { head, tier, route, intent, plan, assumptions } = secondReading;
  return {
    kind: "ReadMergedChange",
    head,
    commit,
    tier,
    route,
    intent,
    steps: fitPlanForReview(plan, []),
    assumptions: [...assumptions],
    ...(hold ? { notBefore: hold.until } : {}),
  };
}

export function wantedAfterMergeBy(state: MergedAndReadAgain | MergedWithDefects): Wanted {
  if (isWaitingForSecondReading(state)) return secondReadingWantedBy(state);
  const { tier, readBy, findings } = state.defects;
  return { kind: "ReportDefects", commit: state.commit, tier, readBy, findings: [...findings] };
}
