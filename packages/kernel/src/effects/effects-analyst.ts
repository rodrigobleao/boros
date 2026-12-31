import { z } from "zod";
import {
  AskSchema,
  AttemptSchema,
  InstructionsSchema,
  IntentSchema,
  StepIndexSchema,
  SummarySchema,
  TitleSchema,
} from "../plan/plan.ts";
import { AttemptsExhaustedFailureSchema, RouteSchema, SessionRefSchema } from "../plan/run.ts";
import { ForecastSchema } from "../policy/forecast.ts";
import { GoOnAtLadderEndSchema, judgeGoOnAtLadderEnd } from "../retry/ladder-end-go-on.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { StateIn } from "../state/evolution.ts";
import { MovedSchema, MovedSinceAnyAnalystSchema } from "../state/movement.ts";
import { groundsToGoOnPastForecast } from "../state/progress.ts";
import type { Wanted } from "./effects.ts";
import { copySessionWhenLeft } from "./effects-session.ts";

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
  session: SessionRefSchema.optional(),
};

export const AnalyzeSpendingSchema = z.object({
  kind: z.literal("AnalyzeSpending"),
  ...askedOfAnyAnalyst,
  spentMicroUsd: z.number().int().nonnegative(),
  forecast: ForecastSchema,
  moved: MovedSchema.optional(),
  afterOrderedRun: z.literal(true).optional(),
});

export const AnalyzeLadderEndSchema = z.object({
  kind: z.literal("AnalyzeLadderEnd"),
  ...askedOfAnyAnalyst,
  feedback: AttemptsExhaustedFailureSchema,
  moved: MovedSinceAnyAnalystSchema,
  goOn: GoOnAtLadderEndSchema,
});

function askAboutStepAtWork(analyzing: StateIn<"analyzing">) {
  const { step, attempt, plan, intent, route, refused, hold } = analyzing;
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
    ...copySessionWhenLeft(analyzing),
  }));
}

export function analysisOf(after: StateIn<"analyzing">): Wanted[] {
  const asked = askAboutStepAtWork(after);
  if (after.question === "ladder_end") {
    const goOn = judgeGoOnAtLadderEnd(after);
    const { failure, movement } = after;
    const moved = movement.movedSinceAnyAnalyst;
    return asked.map((step) => ({ kind: "AnalyzeLadderEnd", ...step, feedback: failure, moved, goOn }));
  }
  const { spentMicroUsd, forecast } = after;
  const spending = { spentMicroUsd, forecast, ...groundsToGoOnPastForecast(after) };
  return asked.map((step) => ({ kind: "AnalyzeSpending", ...step, ...spending }));
}
