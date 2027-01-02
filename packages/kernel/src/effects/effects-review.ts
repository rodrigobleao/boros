import { z } from "zod";
import { CommitsOfJoiningSchema } from "../plan/clashing-paths.ts";
import { copyPartWhenGiven, PartOfRequestSchema } from "../plan/part.ts";
import {
  AskSchema,
  AssumptionsSchema,
  CommitIdSchema,
  IntentSchema,
  MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS,
  type Plan,
  type Step,
  TitleSchema,
} from "../plan/plan.ts";
import { JudgesSchema, TierSchema } from "../plan/risk.ts";
import { GateFailureSchema, RouteSchema, SessionRefSchema } from "../plan/run.ts";
import { type Outside, OutsideSchema } from "../plan/step-paths.ts";
import { InstantSchema } from "../shared/instant.ts";
import { numberRoundOfReview, type StateIn } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";
import type { Wanted } from "./effects.ts";
import { copySessionWhenLeft } from "./effects-session.ts";

/** What the review effect asks: a reading of the change, against what the stream was for. */

/**
 * A step as the reviewer reads it: its title, and what its planner asked of it. A review asked for
 * before the reviewer was told the instructions kept the title alone, as a plain text.
 */
const ReviewedStepSchema = z.preprocess(
  (raw) => (typeof raw === "string" ? { title: raw } : raw),
  z.object({
    title: TitleSchema,
    instructions: z.string().min(1).max(MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS).optional(),
    /** How many characters were cut off the end of the instructions, when the whole plan was longer than a review is shown. */
    omittedChars: z.number().int().positive().optional(),
    outside: OutsideSchema.optional(),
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
  // why: a review stored when each step had a limit of its own may hold more than a whole plan is shown now, and one that is refused is never carried out; held by "is read back when its steps hold more in all than a review is shown of a plan now"
  steps: z.array(ReviewedStepSchema),
  /** What the planners took for granted where the intent did not say. A review asked for before kept none. */
  assumptions: AssumptionsSchema.default([]),
  part: PartOfRequestSchema.optional(),
  /** What of its own judges the change touches, which the reviewer is told to look at. */
  judges: JudgesSchema.optional(),
  /** A refusal of the gates that did not repeat when they were asked again, which the reviewer is told of. */
  flaked: GateFailureSchema.optional(),
  /** Not to be carried out before this instant, when the reviewer could not take the work. */
  notBefore: InstantSchema.optional(),
  session: SessionRefSchema.optional(),
  joined: CommitsOfJoiningSchema.optional(),
});

type ReviewedStep = z.infer<typeof ReviewedStepSchema>;

function mostCharsShownOfEachStep(plan: Plan): number {
  const shortestFirst = plan.map(({ instructions }) => instructions.length).sort((one, other) => one - other);
  let charsLeft = MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS;
  for (const [index, length] of shortestFirst.entries()) {
    const share = Math.floor(charsLeft / (shortestFirst.length - index));
    if (length > share) return share;
    charsLeft -= length;
  }
  return MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS;
}

function cutStepForReview({ title, instructions }: Step, mostChars: number): ReviewedStep {
  const omittedChars = instructions.length - mostChars;
  return {
    title,
    instructions: instructions.slice(0, mostChars),
    ...(omittedChars > 0 ? { omittedChars } : {}),
  };
}

function fitPlanForReview(plan: Plan, outsideOfSteps: readonly (Outside | undefined)[]): ReviewedStep[] {
  const mostChars = mostCharsShownOfEachStep(plan);
  return plan.map((step, index) => {
    const outside = outsideOfSteps[index];
    return { ...cutStepForReview(step, mostChars), ...(outside === undefined ? {} : { outside }) };
  });
}

function copyCommitsOfJoiningWhenRead({ joined }: StateIn<"reviewing">) {
  if (joined === undefined) return {};
  const { head, from, onto } = joined;
  return { joined: { head, from, onto } };
}

/** A review that was put off waits for the instant its runtime gave. */
export function review(after: StreamState): Wanted[] {
  if (after.status !== "reviewing") return [];
  const { head, tier, reviewer, intent, plan, assumptions, hold, judges, flaked, outsideOfSteps } = after;
  const wanted: Wanted = {
    kind: "ReviewChange",
    head,
    round: numberRoundOfReview(after),
    tier,
    route: reviewer,
    intent,
    steps: fitPlanForReview(plan, outsideOfSteps),
    assumptions: [...assumptions],
    ...copyPartWhenGiven(after),
    ...(judges ? { judges } : {}),
    ...(flaked ? { flaked } : {}),
    ...(hold ? { notBefore: hold.until } : {}),
    ...copySessionWhenLeft(after),
    ...copyCommitsOfJoiningWhenRead(after),
  };
  return [wanted];
}
