import { z } from "zod";
import { ForecastSchema } from "../policy/forecast.ts";
import { SummarySchema } from "./plan.ts";
import { HoldSchema, RunUsageSchema, StartSchema } from "./run.ts";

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
  z.object({ type: z.literal("AnalystFailed"), why: SummarySchema, usage: RunUsageSchema }),
  z.object({
    type: z.literal("AnalystPostponed"),
    ...HoldSchema.shape,
    movesTo: StartSchema.optional(),
    usage: RunUsageSchema,
  }),
] as const;
