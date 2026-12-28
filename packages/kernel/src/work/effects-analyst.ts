import { z } from "zod";
import { ForecastSchema } from "../policy/forecast.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { Wanted } from "./effects.ts";
import type { StateIn } from "./evolution.ts";
import { GoOnAtLadderEndSchema, judgeGoOnAtLadderEnd } from "./ladder-end-go-on.ts";
import { MovedSchema, MovedSinceAnyAnalystSchema } from "./movement.ts";
import {
  AskSchema,
  AttemptSchema,
  InstructionsSchema,
  IntentSchema,
  StepIndexSchema,
  SummarySchema,
  TitleSchema,
} from "./plan.ts";
import { AttemptsExhaustedFailureSchema, RouteSchema } from "./run.ts";

const askedOfAnyAnalyst = {
  ask: AskSchema,
  step: StepIndexSchema,
  attempt: AttemptSchema,
  title: TitleSchema,
  instructions: InstructionsSchema,
  intent: IntentSchema,
  steps: z.number().int().min(1),
  route: RouteSchema,
  refused: SummarySchema.optional(),
  notBefore: InstantSchema.optional(),
};

export const AnalyzeSpendingSchema = z.object({
  kind: z.literal("AnalyzeSpending"),
  ...askedOfAnyAnalyst,
  spentMicroUsd: z.number().int().nonnegative(),
  forecast: ForecastSchema,
  moved: MovedSchema.optional(),
});

export const AnalyzeLadderEndSchema = z.object({
  kind: z.literal("AnalyzeLadderEnd"),
  ...askedOfAnyAnalyst,
  feedback: AttemptsExhaustedFailureSchema,
  moved: MovedSinceAnyAnalystSchema,
  goOn: GoOnAtLadderEndSchema,
});

function askAboutStepAtWork({ step, attempt, plan, intent, route, refused, hold }: StateIn<"analyzing">) {
  return plan.slice(step, step + 1).map(({ title, instructions }) => ({
    step,
    attempt,
    title,
    instructions,
    intent,
    steps: plan.length,
    route,
    ...(refused === undefined ? {} : { refused }),
    ...(hold ? { notBefore: hold.until } : {}),
  }));
}

export function analysisOf(after: StateIn<"analyzing">): Wanted[] {
  const asked = askAboutStepAtWork(after);
  const { movement } = after;
  if (after.question === "ladder_end") {
    const goOn = judgeGoOnAtLadderEnd(after);
    const { failure } = after;
    const moved = movement.movedSinceAnyAnalyst;
    return asked.map((step) => ({ kind: "AnalyzeLadderEnd", ...step, feedback: failure, moved, goOn }));
  }
  const { spentMicroUsd, forecast } = after;
  const { moved } = movement;
  return asked.map((step) => ({ kind: "AnalyzeSpending", ...step, spentMicroUsd, forecast, moved }));
}
