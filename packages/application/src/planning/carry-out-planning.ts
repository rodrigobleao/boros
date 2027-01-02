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
import { z } from "zod";
import {
  clipTo,
  cutAgentWordsWithoutKeys,
  isolationFor,
  limitsOf,
  nameSessionCutShort,
  postponedBy,
  refusalOf,
  reportOf,
} from "../agent/ask-runtime.ts";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import { readRunTimesOfProject } from "../agent/run-times.ts";
import { readCommentRuleOfTrunkGuide } from "../briefs/comment-rule.ts";
import { joinDesignNotesFromTrunk } from "../briefs/design-notes.ts";
import { briefSessionThatOnlyReads } from "../briefs/past-limit-told.ts";
import { listHeldGates } from "../gates/gate-request.ts";
import { saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, PendingEffect, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { oneLine } from "../shared/text.ts";
import { PLAN_JSON_SCHEMA, PlanAnswerSchema } from "./plan-answer.ts";
import { planBriefOf } from "./plan-brief.ts";

type PlanEffect = Extract<Effect, { kind: "PlanWork" }>;

const NO_PLAN = "The planner ended without the plan that was asked.";

/** A plan fitted to its limits, under the same name as in the answer, so a refusal names `steps.0.title`. */
const FittedSchema = z.object({ steps: PlanSchema });

/**
 * The most characters of a map that a planner is given: some two thousand tokens, which is room
 * for the modules of a project and a hundred of its files or so.
 */
const MAX_MAP_CHARS = 6_000;

/**
 * What the planner answered, read as a plan and fitted to the limits of one. A plan of more steps
 * than a stream holds is not cut: the steps that would be left out are work that was asked for.
 */
export function planOf(answer: unknown): PlanningOutcome {
  const read = PlanAnswerSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: refusalOf(NO_PLAN, read.error) };
  const { steps, assumptions } = read.data;
  if (steps.length > MAX_STEPS) {
    const why = `The plan has ${steps.length} steps, and a stream holds ${MAX_STEPS}. The work is more than one stream.`;
    return { kind: "failed", why };
  }
  const fitted = FittedSchema.safeParse({
    steps: steps.map((step) => ({
      title: cutAgentWordsWithoutKeys(oneLine(step.title), MAX_TITLE_CHARS),
      instructions: cutAgentWordsWithoutKeys(step.instructions, MAX_INSTRUCTIONS_CHARS),
    })),
  });
  if (!fitted.success) return { kind: "failed", why: refusalOf(NO_PLAN, fitted.error) };
  return {
    kind: "planned",
    plan: fitted.data.steps,
    assumptions: assumptions.slice(0, MAX_ASSUMPTIONS).map((each) => cutAgentWordsWithoutKeys(each)),
  };
}

export function planningOutcomeOf(
  app: Pick<Application, "clock" | "policy">,
  ending: RunEnding,
): PlanningOutcome {
  switch (ending.kind) {
    case "answered":
      return planOf(ending.answer);
    case "failed":
      return { kind: "failed", why: cutAgentWordsWithoutKeys(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
    case "invalid_request":
      return { kind: "invalid_request", why: cutAgentWordsWithoutKeys(ending.why) };
  }
}

/**
 * The map of a project for its planner, when the project asks for one: made now, from the workspace
 * that the planner is about to read, and held to the size that was asked. A map that cannot be
 * made stops nothing. The planner goes without it, as for a project that asks for none, and why is
 * said as a trouble of the map of that project, which is over once a map of it is made.
 */
async function mapOf(
  app: Pick<Application, "codeMap" | "troubles">,
  project: ProjectConfig,
  workspace: WorkspaceRef,
): Promise<string | undefined> {
  if (project.codeMap === undefined) return undefined;
  const about = `the map of the project ${project.id}`;
  const subject = subjectThatMayWorkAgain(about);
  let map: string;
  try {
    map = (await app.codeMap.describe({ project, workspace, maxChars: MAX_MAP_CHARS })).trim();
  } catch (failure) {
    app.troubles.tell(subject, [
      `${about} could not be made, and its planner goes without one: ${saidBy(failure)}`,
    ]);
    return undefined;
  }
  app.troubles.tell(subject, []);
  return map === "" ? undefined : clipTo(map, MAX_MAP_CHARS);
}

/** The request of a planning. The planner reads the repository in the workspace of the stream, as the trunk has it. */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: PlanEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const limits = limitsOf(app);
  const workspace = await app.workspaces.prepare(project, stream);
  const map = await mapOf(app, project, workspace);
  const opening = planBriefOf({
    intent: effect.intent,
    designNotes: await joinDesignNotesFromTrunk(app, project, effect.intent),
    gates: listHeldGates(project),
    guidance: app.skills.plan,
    map,
    commentRule: await readCommentRuleOfTrunkGuide(app.workspaces, project),
    runTimes: await readRunTimesOfProject(app, project, limits),
    maxStepsPerStream: app.policy.maxStepsPerStream,
  });
  return {
    run: { stream, id: pending.id },
    purpose: "plan",
    workspace,
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    route: effect.route,
    instructions: effect.intent,
    ...briefSessionThatOnlyReads(opening, effect),
    limits,
    ...isolationFor(app, project),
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
  const plannedOn = await app.workspaces.trunkCommitUnder(project, pending.stream);
  return {
    type: "ReportPlan",
    outcome: planningOutcomeOf(app, report.ending),
    usage: report.usage,
    ...nameSessionCutShort(report),
    plannedOn,
  };
}
