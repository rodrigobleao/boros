import {
  type Answer,
  type Effect,
  FIRST_ATTEMPT,
  FIRST_STEP,
  MAX_ASSUMPTIONS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_STEPS,
  MAX_TITLE_CHARS,
  type PlanningOutcome,
  PlanSchema,
} from "@boros/kernel";
import { clip, clipTo, isolationFor, limitsOf, reportOf, waitUntil } from "./ask-runtime.ts";
import { planBriefOf } from "./plan-brief.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { PLAN_JSON_SCHEMA, PlanAnswerSchema, type RunEnding, type RunRequest } from "./run-contract.ts";

type PlanEffect = Extract<Effect, { kind: "PlanWork" }>;

const NO_PLAN = "The planner ended without the plan that was asked.";

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/**
 * What the planner answered, read as a plan and fitted to the limits of one. A plan of more steps
 * than a stream holds is not cut: the steps that would be left out are work that was asked for.
 */
function planOf(answer: unknown): PlanningOutcome {
  const read = PlanAnswerSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: NO_PLAN };
  const { steps, assumptions } = read.data;
  if (steps.length > MAX_STEPS) {
    const why = `The plan has ${steps.length} steps, and a stream holds ${MAX_STEPS}. The work is more than one stream.`;
    return { kind: "failed", why };
  }
  const plan = PlanSchema.safeParse(
    steps.map((step) => ({
      title: clipTo(oneLine(step.title), MAX_TITLE_CHARS),
      instructions: clipTo(step.instructions, MAX_INSTRUCTIONS_CHARS),
    })),
  );
  if (!plan.success) return { kind: "failed", why: NO_PLAN };
  return { kind: "planned", plan: plan.data, assumptions: assumptions.slice(0, MAX_ASSUMPTIONS).map(clip) };
}

function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): PlanningOutcome {
  switch (ending.kind) {
    case "answered":
      return planOf(ending.answer);
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return { kind: "postponed", why: clip(ending.why), until: waitUntil(app, ending.until) };
  }
}

/** The request of a planning. The planner reads the repository in the workspace of the stream, as the trunk has it. */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: PlanEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const workspace = await app.workspaces.prepare(project, stream);
  const opening = planBriefOf({ intent: effect.intent, gates: project.gates, guidance: app.skills.plan });
  return {
    run: { stream, id: pending.id },
    purpose: "plan",
    workspace,
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    route: effect.route,
    instructions: effect.intent,
    brief: { opening },
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: PLAN_JSON_SCHEMA,
  };
}

/**
 * Has the work of a stream planned, unless the planning already happened, and reports the plan.
 * Whatever the planner left in the workspace is discarded: the first step starts from the trunk.
 */
export async function carryOutPlanning(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: PlanEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect));
  await app.workspaces.prepare(project, pending.stream);
  return { type: "ReportPlan", outcome: outcomeOf(app, report.ending), usage: report.usage };
}
