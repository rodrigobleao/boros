import { type Answer, type Effect, EffectIdSchema, type RunOutcome } from "@boros/kernel";
import { clip, isolationFor, limitsOf, reportOf, waitUntil } from "./ask-runtime.ts";
import { briefOf } from "./brief.ts";
import type { Application, PendingEffect, WorkspaceRef } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import {
  RUN_VERDICT_JSON_SCHEMA,
  type RunEnding,
  type RunRequest,
  RunVerdictSchema,
} from "./run-contract.ts";

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

/** What the round of setup of a run is called: the name of the run, marked. */
const SETUP_SUFFIX = "-setup";

const NO_REPORT = "The agent ended without the report that was asked.";

/** An agent that says it is blocked gave an honest answer: the run did not do the step. */
function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): RunOutcome {
  switch (ending.kind) {
    case "answered": {
      const verdict = RunVerdictSchema.safeParse(ending.answer);
      if (!verdict.success) return { kind: "failed", why: NO_REPORT };
      const { status, summary } = verdict.data;
      return status === "done"
        ? { kind: "succeeded", summary: clip(summary) }
        : { kind: "failed", why: clip(summary) };
    }
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return { kind: "postponed", why: clip(ending.why), until: waitUntil(app, ending.until) };
  }
}

/**
 * Makes the workspace ready for the run with the commands of the project. A run in a workspace that
 * could not be made ready would fail for a reason that is not its own, so this fails the effect.
 */
async function setUp(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  workspace: WorkspaceRef,
): Promise<void> {
  if (project.setup.length === 0) return;
  const ref = { stream: pending.stream, id: EffectIdSchema.parse(`${pending.id}${SETUP_SUFFIX}`) };
  const { setup: gates, environment } = project;
  const outcome = await app.gates.run({ ref, workspace, gates, environment });
  if (outcome.kind === "failed") {
    throw new Error(`The workspace could not be made ready: ${outcome.gate} failed. ${outcome.detail}`);
  }
}

/**
 * The request of a run. A run that goes on from an earlier one keeps what is in the workspace;
 * the first run of a step starts from a clean one.
 */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const { step, attempt, title, instructions, intent, steps, route, continues } = effect;
  const workspace = continues
    ? await app.workspaces.reopen(project, stream)
    : await app.workspaces.prepare(project, stream);
  await setUp(app, project, pending, workspace);
  const brief = briefOf({
    intent,
    step,
    steps,
    title,
    instructions,
    gates: project.gates,
    setup: project.setup,
    guidance: app.skills.implement,
    continues,
  });
  return {
    run: { stream, id: pending.id },
    purpose: "implement",
    workspace,
    step,
    attempt,
    route,
    instructions,
    brief,
    ...(continues?.session === undefined ? {} : { session: continues.session }),
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
  };
}

/** Carries out a run of a step, unless it already happened, and turns its report into the one for the stream. */
export async function carryOutRun(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect));
  return {
    type: "ReportRun",
    outcome: outcomeOf(app, report.ending),
    usage: report.usage,
    ...(report.session === undefined ? {} : { session: report.session }),
  };
}
