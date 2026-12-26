import type { Answer, Continuation, Effect, GateFailure, RunOutcome, StreamId } from "@boros/kernel";
import { clip, isolationFor, limitsOf, postponedBy, refusalOf, reportOf } from "./ask-runtime.ts";
import { briefOf } from "./brief.ts";
import { joinDesignNotesFromTrunk } from "./design-notes.ts";
import { failedAttempts, findingsOwed, refusalsOf } from "./history.ts";
import type { Application, PendingEffect, StoredEvent, WorkspaceRef } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import {
  RUN_VERDICT_JSON_SCHEMA,
  type RunEnding,
  type RunRequest,
  type RunVerdict,
  RunVerdictSchema,
} from "./run-contract.ts";
import { setupOf } from "./work.ts";

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

const NO_REPORT = "The agent ended without the report that was asked.";

function outcomeOfVerdict({ status, summary }: RunVerdict): RunOutcome {
  const words = clip(summary);
  switch (status) {
    case "done":
      return { kind: "succeeded", summary: words };
    case "blocked":
      return { kind: "failed", why: words };
    case "out_of_reach":
      return { kind: "out_of_reach", why: words };
  }
}

/** An agent that says it is blocked gave an honest answer: the run did not do the step. */
function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): RunOutcome {
  switch (ending.kind) {
    case "answered": {
      const verdict = RunVerdictSchema.safeParse(ending.answer);
      if (!verdict.success) return { kind: "failed", why: refusalOf(NO_REPORT, verdict.error) };
      return outcomeOfVerdict(verdict.data);
    }
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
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
  const { repository, setup: gates, environment } = project;
  const ref = setupOf(pending);
  const outcome = await app.gates.run({ ref, workspace, repository, gates, environment });
  if (outcome.kind === "failed") {
    throw new Error(`The workspace could not be made ready: ${outcome.gate} failed. ${outcome.detail}`);
  }
}

/**
 * The workspace of a run. The first run of a step starts from a clean one, and so does a run that
 * starts the step again after others failed it: at the last commit that passed, with their work put
 * aside. A run that goes on from an earlier one keeps what is there. A run that answers a trunk
 * that changed the same lines gets the work of the stream put on top of that trunk first. Not when
 * a run was cut short and goes on: what it had settled by then is in the folder, and is kept.
 */
function opened(
  app: Application,
  project: ProjectConfig,
  stream: StreamId,
  continues: Continuation | undefined,
): Promise<WorkspaceRef> {
  const startsAgain = continues?.clean === true && !continues.interrupted;
  if (!continues || startsAgain) return app.workspaces.prepare(project, stream);
  const clashed = continues.feedback?.kind === "conflict" && !continues.interrupted;
  return clashed ? app.workspaces.replant(project, stream) : app.workspaces.reopen(project, stream);
}

/**
 * What the gates answered to the earlier attempts at the step, read from the log, for a run that
 * starts the step again. A run that goes on from the work of the last one is told that failure alone.
 */
function refusalsFor(history: readonly StoredEvent[], effect: RunEffect): GateFailure[] {
  if (!effect.continues?.clean) return [];
  return refusalsOf(failedAttempts(history, effect.step));
}

/** The request of a run, in a workspace opened the way that run needs it. */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const { step, attempt, title, instructions, intent, steps, route, continues, diagnosis } = effect;
  const workspace = await opened(app, project, stream, continues);
  await setUp(app, project, pending, workspace);
  const history = continues ? await app.store.transaction((tx) => tx.eventsOf(stream)) : [];
  const brief = briefOf({
    intent,
    step,
    steps,
    title,
    instructions,
    designNotes: await joinDesignNotesFromTrunk(app, project, intent),
    gates: project.gates,
    remoteChecks: project.checks,
    setup: project.setup,
    generated: project.generated,
    guidance: app.skills.implement,
    continues,
    diagnosis,
    refusals: refusalsFor(history, effect),
    owed: findingsOwed(history),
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
  const base = await app.workspaces.trunkCommitUnder(project, pending.stream);
  return {
    type: "ReportRun",
    outcome: outcomeOf(app, report.ending),
    usage: report.usage,
    ...(report.session === undefined ? {} : { session: report.session }),
    base,
  };
}
