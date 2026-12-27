import { z } from "zod";
import { ForecastSchema } from "../policy/forecast.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { Wanted } from "./effects.ts";
import type { StateIn } from "./evolution.ts";
import { MovedSchema } from "./movement.ts";
import {
  AskSchema,
  AttemptSchema,
  InstructionsSchema,
  IntentSchema,
  StepIndexSchema,
  SummarySchema,
  TitleSchema,
} from "./plan.ts";
import { RouteSchema } from "./run.ts";

export const AnalyzeSpendingSchema = z.object({
  kind: z.literal("AnalyzeSpending"),
  ask: AskSchema,
  step: StepIndexSchema,
  attempt: AttemptSchema,
  title: TitleSchema,
  instructions: InstructionsSchema,
  intent: IntentSchema,
  steps: z.number().int().min(1),
  route: RouteSchema,
  spentMicroUsd: z.number().int().nonnegative(),
  forecast: ForecastSchema,
  moved: MovedSchema.optional(),
  refused: SummarySchema.optional(),
  notBefore: InstantSchema.optional(),
});

export function analysisOf(after: StateIn<"analyzing">): Wanted[] {
  const { step, attempt, plan, intent, route, spentMicroUsd, forecast, movement, refused, hold } = after;
  return plan.slice(step, step + 1).map(({ title, instructions }) => ({
    kind: "AnalyzeSpending",
    step,
    attempt,
    title,
    instructions,
    intent,
    steps: plan.length,
    route,
    spentMicroUsd,
    forecast,
    moved: movement.moved,
    ...(refused === undefined ? {} : { refused }),
    ...(hold ? { notBefore: hold.until } : {}),
  }));
}
