import { type Answer, type Effect, type GateFailure, NO_USAGE, type RunOutcome } from "@boros/kernel";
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
import { briefOf } from "../briefs/brief.ts";
import { briefOfShortMend } from "../briefs/brief-of-short-mend.ts";
import { joinDesignNotesFromTrunk } from "../briefs/design-notes.ts";
import { isCurrentTrunkNeeded, readWorkPutOnNewerTrunk } from "../briefs/newer-trunk.ts";
import { keepBeginningOfDetail } from "../gates/carry-out-gates.ts";
import { listHeldGates, requestSetupOfWorkspace } from "../gates/gate-request.ts";
import { readJudgeOfRefusedChange, readWholeChangeRefusedOnceSealed } from "../gates/refused-whole.ts";
import { runRoundOnThisMachine } from "../installation/run-round-on-this-machine.ts";
import { failedAttempts, findingsOwed, refusalsOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { findShortMendAnsweredByRun } from "../log/refused-change.ts";
import type { Application, PendingEffect, StoredEvent, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type OpenedForRun, openWorkspaceOfRun, type RunToOpen } from "./open-workspace-of-run.ts";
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
  app: Pick<Application, "gates" | "store" | "clock" | "troubles">,
  { project, pending, lostStarts }: RunToOpen,
  workspace: WorkspaceRef,
): Promise<GateFailure | undefined> {
  if (project.setup.length === 0) return undefined;
  const setup = requestSetupOfWorkspace(project, { ref: setupOf(pending), workspace });
  // why: the round of the setup has the name of the run, so the answers from before the loss would be found and no command would run; held by "runs the setup again in the folder of a lost run, before its agent"
  const lostStartsOfItsRun = lostStarts.length;
  const gates = setup.gates.map((command) => ({ ...command, judgesNoWork: true, lostStartsOfItsRun }));
  const outcome = await runRoundOnThisMachine(app, { ...setup, gates });
  if (outcome.kind === "passed") return undefined;
  return { gate: outcome.gate, detail: keepBeginningOfDetail(outcome.detail) };
}

type PreparedRun = {
  readonly effect: RunEffect;
  readonly history: readonly StoredEvent[];
  readonly needsCurrentTrunk: boolean;
  readonly opened: OpenedForRun;
};

function listRefusalsToldAtCleanStart({ effect, history, opened }: PreparedRun): GateFailure[] {
  const { step, continues } = effect;
  const startsAgain = continues?.clean || opened.afterLosses?.startedFrom !== undefined;
  return startsAgain ? refusalsOf(failedAttempts(history, step)) : [];
}

async function writeBriefOfRun(
  app: Application,
  project: ProjectConfig,
  { stream }: PendingEffect,
  run: PreparedRun,
): Promise<Brief> {
  const { step, title, instructions, intent, part, steps, continues, diagnosis } = run.effect;
  const { history, opened } = run;
  const { afterLosses } = opened;
  const gates = listHeldGates(project);
  const remoteChecks = project.checks;
  const guidance = app.skills.implement;
  const mend = continues && findShortMendAnsweredByRun(continues, history);
  if (mend) return briefOfShortMend({ mend, gates, remoteChecks, guidance, continues, afterLosses });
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
    refusals: listRefusalsToldAtCleanStart(run),
    owed: findingsOwed(history),
    refusedWhole: readWholeChangeRefusedOnceSealed(project, history),
    judgeOfChange: readJudgeOfRefusedChange(history),
    onNewerTrunk: run.needsCurrentTrunk
      ? await readWorkPutOnNewerTrunk(app, project, stream, history)
      : undefined,
    afterLosses,
  });
}

async function findSessionToPickUp(
  { runtime }: Pick<Application, "runtime">,
  { stream, id }: PendingEffect,
  { effect, opened: { afterLosses } }: PreparedRun,
): Promise<Pick<RunRequest, "session">> {
  const kept = afterLosses?.kind === "goes_on" ? await runtime.findKeptSession({ stream, id }) : undefined;
  // why: after a clean start the session of before knows a folder that was put aside, and may be what the runs die of; held by "picks up no session at the clean start, and only the one of that start after it"
  const isSessionOfWorkPutAside = afterLosses?.startedFrom !== undefined;
  const session = kept ?? (isSessionOfWorkPutAside ? undefined : effect.continues?.session);
  return session === undefined ? {} : { session };
}

async function writeRequestOfRun(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  run: PreparedRun,
): Promise<RunRequest> {
  const { step, attempt, instructions, route } = run.effect;
  const brief = await writeBriefOfRun(app, project, pending, run);
  return {
    run: { stream: pending.stream, id: pending.id },
    purpose: "implement",
    workspace: run.opened.workspace,
    step,
    attempt,
    route,
    instructions,
    brief,
    ...(await findSessionToPickUp(app, pending, run)),
    limits: limitsOf(app),
    ...isolationFor(app, project),
    environment: project.environment,
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
  };
}

function readHistoryForRun(
  { store }: Pick<Application, "store">,
  { stream }: PendingEffect,
  { continues }: RunEffect,
): Promise<readonly StoredEvent[]> {
  return store.transaction(async (tx) => {
    if (continues) return tx.eventsOf(stream);
    // why: nothing of the log is told to a run that goes on from no other, so a log that cannot be read does not keep it from being carried out; held by "carries out once the effect that such a stream still waited for, and is rid of it: the report is rejected"
    return (await logOf(tx, stream)).history;
  });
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
  const { stream, id } = pending;
  const { continues } = effect;
  const history = await readHistoryForRun(app, pending, effect);
  const needsCurrentTrunk = continues !== undefined && (await isCurrentTrunkNeeded(app, stream, continues));
  const lostStarts = await app.runtime.listLostStarts({ stream, id });
  const run = { project, pending, effect, history, needsCurrentTrunk, lostStarts };
  const opened = await openWorkspaceOfRun(app, run);
  const setupThatCouldNotRun = await runSetupOfWorkspace(app, run, opened.workspace);
  if (setupThatCouldNotRun !== undefined) {
    return {
      type: "ReportRun",
      outcome: { kind: "setup_could_not_run", ...setupThatCouldNotRun },
      usage: NO_USAGE,
    };
  }
  const request = await writeRequestOfRun(app, project, pending, { ...run, opened });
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
