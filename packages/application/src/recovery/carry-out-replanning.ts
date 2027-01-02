import { type Answer, type Effect, FIRST_ATTEMPT } from "@boros/kernel";
import { isolationFor, limitsOf, nameSessionCutShort, reportOf } from "../agent/ask-runtime.ts";
import type { RunRequest } from "../agent/run-contract.ts";
import { readRunTimesOfProject } from "../agent/run-times.ts";
import { readCommentRuleOfTrunkGuide } from "../briefs/comment-rule.ts";
import { briefSessionThatOnlyReads } from "../briefs/past-limit-told.ts";
import { listHeldGates } from "../gates/gate-request.ts";
import { failedAttempts, refusalsOf } from "../log/history.ts";
import { planningOutcomeOf } from "../planning/carry-out-planning.ts";
import { PLAN_JSON_SCHEMA } from "../planning/plan-answer.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { replanBriefOf } from "./replan-brief.ts";

type ReplanEffect = Extract<Effect, { kind: "ReplanWork" }>;

async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReplanEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const limits = limitsOf(app);
  const { intent, plan, step, part, feedback, diagnosis } = effect;
  const workspace = await app.workspaces.locate(project, stream);
  const attempts = await app.store.transaction(async (tx) => failedAttempts(await tx.eventsOf(stream), step));
  const opening = replanBriefOf({
    intent,
    plan,
    step,
    part,
    maxStepsPerStream: app.policy.maxStepsPerStream,
    trunk: project.trunk,
    gates: listHeldGates(project),
    guidance: app.skills.plan,
    feedback,
    diagnosis,
    refusals: refusalsOf(attempts),
    attempts,
    commentRule: await readCommentRuleOfTrunkGuide(app.workspaces, project),
    runTimes: await readRunTimesOfProject(app, project, limits),
  });
  return {
    run: { stream, id: pending.id },
    purpose: "replan",
    workspace,
    step,
    attempt: FIRST_ATTEMPT,
    route: effect.route,
    instructions: intent,
    ...briefSessionThatOnlyReads(opening, effect),
    limits,
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: PLAN_JSON_SCHEMA,
  };
}

/**
 * Has what is left of a stream planned again, unless that already happened, and reports the new
 * steps as a plan is reported. The workspace is left as it is: the first of the new steps starts
 * from a clean one, and a stream that stops here is taken up again from the work that failed.
 */
export async function carryOutReplanning(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReplanEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect));
  return {
    type: "ReportPlan",
    outcome: planningOutcomeOf(app, report.ending),
    usage: report.usage,
    ...nameSessionCutShort(report),
  };
}
