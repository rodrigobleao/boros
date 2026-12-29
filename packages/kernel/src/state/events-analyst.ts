import { z } from "zod";
import { StepIndexSchema, SummarySchema } from "../plan/plan.ts";
import {
  AttemptsExhaustedFailureSchema,
  HoldSchema,
  RouteSchema,
  RunUsageSchema,
  StartSchema,
} from "../plan/run.ts";
import { ForecastSchema } from "../policy/forecast.ts";

export const analystEventSchemas = [
  z.object({
    type: z.literal("AnalystAsked"),
    spentMicroUsd: z.number().int().nonnegative(),
    forecast: ForecastSchema,
    ...StartSchema.shape,
  }),
  z.object({
    type: z.literal("AnalystSaidGoOn"),
    forecast: ForecastSchema,
    why: SummarySchema.min(1),
    usage: RunUsageSchema,
  }),
  z.object({ type: z.literal("AnalystSaidReplan"), why: SummarySchema.min(1), usage: RunUsageSchema }),
  z.object({ type: z.literal("AnalystSaidEnd"), why: SummarySchema.min(1), usage: RunUsageSchema }),
  z.object({
    type: z.literal("AnalystAskedAtLadderEnd"),
    step: StepIndexSchema,
    feedback: AttemptsExhaustedFailureSchema,
    route: RouteSchema,
  }),
  z.object({
    type: z.literal("AnalystSaidGoOnAtLadderEnd"),
    why: SummarySchema.min(1),
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("AnalystSaidStopAtLadderEnd"),
    why: SummarySchema.min(1),
    usage: RunUsageSchema,
  }),
  z.object({ type: z.literal("AnalystFailed"), why: SummarySchema, usage: RunUsageSchema }),
  z.object({
    type: z.literal("AnalystPostponed"),
    ...HoldSchema.shape,
    movesTo: StartSchema.optional(),
    usage: RunUsageSchema,
  }),
] as const;
