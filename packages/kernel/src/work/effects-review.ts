import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import type { Wanted } from "./effects.ts";
import {
  AskSchema,
  AssumptionsSchema,
  CommitIdSchema,
  IntentSchema,
  MAX_REVIEWED_INSTRUCTIONS_CHARS,
  type Step,
  TitleSchema,
} from "./plan.ts";
import { JudgesSchema, TierSchema } from "./risk.ts";
import { GateFailureSchema, RouteSchema } from "./run.ts";
import type { StreamState } from "./state.ts";

/** What the review effect asks: a reading of the change, against what the stream was for. */

/**
 * A step as the reviewer reads it: its title, and what its planner asked of it. A review asked for
 * before the reviewer was told the instructions kept the title alone, as a plain text.
 */
const ReviewedStepSchema = z.preprocess(
  (raw) => (typeof raw === "string" ? { title: raw } : raw),
  z.object({
    title: TitleSchema,
    instructions: z.string().min(1).max(MAX_REVIEWED_INSTRUCTIONS_CHARS).optional(),
    /** How many characters of the instructions were cut off their end, when they were longer than a review is shown. */
    omittedChars: z.number().int().positive().optional(),
  }),
);

export const ReviewChangeSchema = z.object({
  kind: z.literal("ReviewChange"),
  ask: AskSchema,
  head: CommitIdSchema,
  round: z.number().int().positive(),
  tier: TierSchema,
  route: RouteSchema,
  /** What the stream is for and what its steps asked, so the review reads the change against them. */
  intent: IntentSchema,
  steps: z.array(ReviewedStepSchema),
  /** What the planners took for granted where the intent did not say. A review asked for before kept none. */
  assumptions: AssumptionsSchema.default([]),
  /** What of its own judges the change touches, which the reviewer is told to look at. */
  judges: JudgesSchema.optional(),
  /** A refusal of the gates that did not repeat when they were asked again, which the reviewer is told of. */
  flaked: GateFailureSchema.optional(),
  /** Not to be carried out before this instant, when the reviewer could not take the work. */
  notBefore: InstantSchema.optional(),
});

/** A step cut to what a review is shown, saying how much was cut, so the reviewer knows it does not see all of it. */
function reviewed({ title, instructions }: Step): z.infer<typeof ReviewedStepSchema> {
  const omittedChars = instructions.length - MAX_REVIEWED_INSTRUCTIONS_CHARS;
  return {
    title,
    instructions: instructions.slice(0, MAX_REVIEWED_INSTRUCTIONS_CHARS),
    ...(omittedChars > 0 ? { omittedChars } : {}),
  };
}

/** A review that was put off waits for the instant its runtime gave. */
export function review(after: StreamState): Wanted[] {
  if (after.status !== "reviewing") return [];
  const { head, tier, reviewer, intent, plan, assumptions, reviewRound, hold, judges, flaked } = after;
  const steps = plan.map(reviewed);
  const wanted: Wanted = {
    kind: "ReviewChange",
    head,
    round: reviewRound,
    tier,
    route: reviewer,
    intent,
    steps,
    assumptions: [...assumptions],
    ...(judges ? { judges } : {}),
    ...(flaked ? { flaked } : {}),
    ...(hold ? { notBefore: hold.until } : {}),
  };
  return [wanted];
}
