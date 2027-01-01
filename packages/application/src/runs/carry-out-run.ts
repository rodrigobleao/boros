import {
  type Answer,
  type Continuation,
  type Effect,
  type GateFailure,
  NO_USAGE,
  type RunOutcome,
  type StreamId,
} from "@boros/kernel";
import {
  cutAgentWordsWithoutKeys,
  findReportOfEarlierRun,
  isolationFor,
  limitsOf,
  postponedBy,
  refusalOf,
  startRunOfEffect,
} from "../agent/ask-runtime.ts";
import { reportPartOfBorosNamedIn } from "../agent/part-of-boros-answer.ts";
import type { Brief, RunEnding, RunReport, RunRequest } from "../agent/run-contract.ts";
import { refuseRunToldToEnd } from "../agent/start-of-agent.ts";
import { setupOf } from "../agent/work.ts";
import { briefOf, briefOfShortMend } from "../briefs/brief.ts";
import { joinDesignNotesFromTrunk } from "../briefs/design-notes.ts";
import {
  isCurrentTrunkNeeded,
  openWorkspaceOnCurrentTrunk,
  readWorkPutOnNewerTrunk,
} from "../briefs/newer-trunk.ts";
import { keepBeginningOfDetail } from "../gates/carry-out-gates.ts";
import { listHeldGates, requestSetupOfWorkspace } from "../gates/gate-request.ts";
import { readJudgeOfRefusedChange, readWholeChangeRefusedOnceSealed } from "../gates/refused-whole.ts";
import { failedAttempts, findingsOwed, refusalsOf } from "../log/history.ts";
import { findShortMendAnsweredByRun } from "../log/refused-change.ts";
import type { Application, PendingEffect, StoredEvent, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { RUN_VERDICT_JSON_SCHEMA, type RunVerdict, RunVerdictSchema } from "./run-answer.ts";

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

const NO_REPORT = "The agent ended without the report that was asked.";

function outcomeOfVerdict(verdict: RunVerdict): RunOutcome {
  const words = cutAgentWordsWithoutKeys(verdict.summary);
  switch (verdict.status) {
    case "done":
      return { kind: "succeeded", summary: words, ...reportPartOfBorosNamedIn(verdict) };
    case "blocked":
      return { kind: "failed", why: words, ...reportPartOfBorosNamedIn(verdict) };
    case "out_of_reach":
      return { kind: "out_of_reach", why: words };
    case "outside":
      return { kind: "blocked_outside", why: words };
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
      return {
        kind: ending.cause === "time_limit" ? "past_limit" : "failed",
        why: cutAgentWordsWithoutKeys(ending.why),
      };
    case "postponed":
      return postponedBy(app, ending);
    case "invalid_request":
      return { kind: "invalid_request", why: cutAgentWordsWithoutKeys(ending.why) };
  }
}

async function runSetupOfWorkspace(
  app: Pick<Application, "gates">,
  project: ProjectConfig,
  pending: PendingEffect,
  workspace: WorkspaceRef,
): Promise<GateFailure | undefined> {
  if (project.setup.length === 0) return undefined;
  const setup = requestSetupOfWorkspace(project, { ref: setupOf(pending), workspace });
  const gates = setup.gates.map((command) => ({ ...command, judgesNoWork: true }));
  const outcome = await app.gates.runRound({ ...setup, gates });
  if (outcome.kind === "passed") return undefined;
  return { gate: outcome.gate, detail: keepBeginningOfDetail(outcome.detail) };
}

function goesOnFromLastRun({ interrupted, faultOutside }: Continuation): boolean {
  return interrupted || faultOutside !== undefined;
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
  needsCurrentTrunk: boolean,
): Promise<WorkspaceRef> {
  const startsAgain = continues?.clean === true && !goesOnFromLastRun(continues);
  if (!continues || startsAgain) return app.workspaces.prepare(project, stream);
  const clashed = continues.feedback?.kind === "conflict" && !goesOnFromLastRun(continues);
  if (clashed) return app.workspaces.replant(project, stream);
  if (needsCurrentTrunk && !goesOnFromLastRun(continues))
    return openWorkspaceOnCurrentTrunk(app, project, stream);
  return app.workspaces.reopen(project, stream);
}

/**
 * What the gates answered to the earlier attempts at the step, read from the log, for a run that
 * starts the step again. A run that goes on from the work of the last one is told that failure alone.
 */
function refusalsFor(history: readonly StoredEvent[], effect: RunEffect): GateFailure[] {
  if (!effect.continues?.clean) return [];
  return refusalsOf(failedAttempts(history, effect.step));
}

async function writeBriefOfRun(
  app: Application,
  project: ProjectConfig,
  { stream }: PendingEffect,
  effect: RunEffect,
  needsCurrentTrunk: boolean,
): Promise<Brief> {
  const { step, title, instructions, intent, part, steps, continues, diagnosis } = effect;
  const history = continues ? await app.store.transaction((tx) => tx.eventsOf(stream)) : [];
  const gates = listHeldGates(project);
  const remoteChecks = project.checks;
  const guidance = app.skills.implement;
  const mend = continues && findShortMendAnsweredByRun(continues, history);
  if (mend) return briefOfShortMend({ mend, gates, remoteChecks, guidance, continues });
  return briefOf({
    intent,
    part,
    step,
    steps,
    title,
    instructions,
    designNotes: await joinDesignNotesFromTrunk(app, project, intent),
    gates,
    remoteChecks,
    setup: project.setup,
    generated: project.generated,
    guidance,
    continues,
    diagnosis,
    refusals: refusalsFor(history, effect),
    owed: findingsOwed(history),
    refusedWhole: readWholeChangeRefusedOnceSealed(project, history),
    judgeOfChange: readJudgeOfRefusedChange(history),
    onNewerTrunk: needsCurrentTrunk
      ? await readWorkPutOnNewerTrunk(app, project, stream, history)
      : undefined,
  });
}

async function writeRequestOfRun(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
  { workspace, needsCurrentTrunk }: { readonly workspace: WorkspaceRef; readonly needsCurrentTrunk: boolean },
): Promise<RunRequest> {
  const { step, attempt, instructions, route, continues } = effect;
  const brief = await writeBriefOfRun(app, project, pending, effect, needsCurrentTrunk);
  return {
    run: { stream: pending.stream, id: pending.id },
    purpose: "implement",
    workspace,
    step,
    attempt,
    route,
    instructions,
    brief,
    ...(continues?.session === undefined ? {} : { session: continues.session }),
    limits: limitsOf(app),
    ...isolationFor(app, project),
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
  const earlier = await findReportOfEarlierRun(app, pending);
  if (earlier !== undefined) return answerWithReportOfRun(app, project, pending, earlier);
  await refuseRunToldToEnd(app, pending);
  const { stream } = pending;
  const { continues } = effect;
  const needsCurrentTrunk = continues !== undefined && (await isCurrentTrunkNeeded(app, stream, continues));
  const workspace = await opened(app, project, stream, continues, needsCurrentTrunk);
  const setupThatCouldNotRun = await runSetupOfWorkspace(app, project, pending, workspace);
  if (setupThatCouldNotRun !== undefined) {
    return {
      type: "ReportRun",
      outcome: { kind: "setup_could_not_run", ...setupThatCouldNotRun },
      usage: NO_USAGE,
    };
  }
  const request = await writeRequestOfRun(app, project, pending, effect, { workspace, needsCurrentTrunk });
  return answerWithReportOfRun(app, project, pending, await startRunOfEffect(app, pending, request));
}

async function answerWithReportOfRun(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  report: RunReport,
): Promise<Answer> {
  const base = await app.workspaces.trunkCommitUnder(project, pending.stream);
  return {
    type: "ReportRun",
    outcome: outcomeOf(app, report.ending),
    usage: report.usage,
    ...(report.session === undefined ? {} : { session: report.session }),
    base,
  };
}
