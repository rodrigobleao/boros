import {
  type Answer,
  type Change,
  type CommitId,
  type Effect,
  isCouldNotRun,
  isWaitingForLastWord,
  MAX_CHANGED_PATH_CHARS,
  MAX_CHANGED_PATHS,
  nextEffectTryAt,
  type Place,
  type StreamCommand,
  type StreamId,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { hasAgentBegun } from "../agent/start-of-agent.ts";
import { type GiveUpIfPaused, giveUpLongWaitsOnPause, giveUpWhen } from "../agent/waits-under-pause.ts";
import { answerBeforeLastGates, carryOutEntryGates } from "../gates/carry-out-entry-gates.ts";
import { carryOutChecks, carryOutGates } from "../gates/carry-out-gates.ts";
import { readTrunkAfterEntry } from "../gates/read-trunk-after-entry.ts";
import { type NextOfWaitForTrunk, settleWaitForTrunk, type WaitForTrunk } from "../gates/wait-for-trunk.ts";
import { type CommandResult, handleCommand, NotRecorded, systemCommandMeta } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import { carryOutSeal } from "../merge/carry-out-seal.ts";
import { closeRecord, recordChange } from "../merge/change-record.ts";
import { recordThatIntegrationBegan } from "../merge/entry-line.ts";
import {
  type IdsOfPauses,
  isAnswerHeldByPause,
  isEffectHeldByPause,
  readIdsOfPauses,
} from "../orders/pauses-of-project.ts";
import { carryOutPlanning } from "../planning/carry-out-planning.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { stopQueueWhenCauseIsShared } from "../queue/stop-queue-of-project.ts";
import { isHeldByStoppedQueue } from "../queue/stopped-queue.ts";
import { carryOutAnalysis } from "../recovery/carry-out-analysis.ts";
import { carryOutDiagnosis } from "../recovery/carry-out-diagnosis.ts";
import { carryOutLadderEndAnalysis } from "../recovery/carry-out-ladder-end-analysis.ts";
import { carryOutReplanning } from "../recovery/carry-out-replanning.ts";
import { noticeOf } from "../reports/notice.ts";
import { carryOutReview } from "../review/carry-out-review.ts";
import { carryOutRun } from "../runs/carry-out-run.ts";
import { keepBeginningOfFailure } from "../shared/lines-that-hold-keys.ts";

/**
 * How many times carrying out an effect may fail before boros gives it up and tells the stream.
 * An adapter that still fails after the pauses of the policy between three tries is not having a
 * bad moment.
 */
const MAX_EFFECT_ATTEMPTS = 3;

type Attempt =
  | { readonly kind: "done"; readonly answer: Answer | undefined }
  | { readonly kind: "failed"; readonly why: string };

type AttemptOrWait = Attempt | { readonly kind: "waits"; readonly next: NextOfWaitForTrunk };

/**
 * What of a change fits in a report. A file that does not fit is counted, never dropped in silence
 * and never cut: the risk of a file that is not named whole cannot be known.
 */
function withinLimits(change: Change): Change {
  const named = change.paths.filter((path) => path.length <= MAX_CHANGED_PATH_CHARS);
  const paths = named.slice(0, MAX_CHANGED_PATHS);
  const omitted = (change.omitted ?? 0) + change.paths.length - paths.length;
  const kept = new Set(paths);
  const tookFrom = change.tookFrom?.filter((path) => kept.has(path));
  return {
    paths,
    lines: change.lines,
    filesWithUncountedLines: change.filesWithUncountedLines,
    ...(omitted > 0 ? { omitted } : {}),
    ...(tookFrom === undefined ? {} : { tookFrom }),
  };
}

/** How a command names a file of the folder it runs in, when it says so. */
const HERE = "./";
const FOLDER_SEPARATOR = "/";

/**
 * The files of the repository that a command names. Its arguments may each be one. Its program is
 * one only when it is given as a path: a bare name is looked for among the programs of the machine.
 */
function filesNamedBy(command: readonly string[]): string[] {
  const [program, ...args] = command;
  const words = program?.includes(FOLDER_SEPARATOR) ? [program, ...args] : args;
  return words.map((word) => (word.startsWith(HERE) ? word.slice(HERE.length) : word));
}

/**
 * The files that the commands of a project run by name, among the ones a change touched. A gate
 * that is a script of the repository is one of its checks whatever it is called.
 */
function runByGates(project: ProjectConfig, change: Change): Change {
  const commands = [...project.setup, ...project.gates].map((gate) => gate.command);
  const named = new Set(commands.flatMap(filesNamedBy));
  const run = change.paths.filter((path) => named.has(path));
  return run.length === 0 ? change : { ...change, runByGates: run };
}

/**
 * Tells the outside that a stream is over. Nothing comes back of it. A stream that is over without
 * being in the trunk has its record at the forge closed first, which stops nothing.
 */
async function announce(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<undefined> {
  const history = await app.store.transaction((tx) => tx.eventsOf(pending.stream));
  await closeRecord(app, project, pending.stream, history);
  const notice = noticeOf(pending, history);
  if (notice) await app.notifier.announce(project, notice);
  return undefined;
}

/**
 * Tells a stream where the record of its change is seen, so that the log holds it. It is no report:
 * the stream waits for none of it, and takes each address once however many times it is told.
 */
function noteRecord(app: Application, pending: PendingEffect, record: Place): Promise<CommandResult> {
  const meta = systemCommandMeta(app, pending.origin);
  return app.store.transaction((tx) =>
    handleCommand(app, tx, meta, pending.stream, { type: "RecordChange", record }),
  );
}

async function assessWholeChange(app: Application, project: ProjectConfig, stream: StreamId, head: CommitId) {
  const change = await app.workspaces.changes(project, stream, head);
  return { type: "ReportChange", change: runByGates(project, withinLimits(change)) } as const;
}

/** Carries out one effect through the ports, and says what it found. An announcement finds nothing. */
async function carryOutEffect(
  app: Application,
  pending: PendingEffect,
  giveUpIfPaused: GiveUpIfPaused,
): Promise<Answer | WaitForTrunk | undefined> {
  const project = app.projects.find(pending.origin.project);
  if (!project) throw new Error(`The project ${pending.origin.project} is not registered.`);
  const { effect, stream } = pending;
  switch (effect.kind) {
    case "Announce":
      return announce(app, project, pending);
    case "ReadTrunk":
      return readTrunkAfterEntry(app, project, pending, effect, giveUpIfPaused);
    case "PlanWork":
      return carryOutPlanning(app, project, pending, effect);
    case "ExecuteRun":
      return carryOutRun(app, project, pending, effect);
    case "DiagnoseStep":
      return carryOutDiagnosis(app, project, pending, effect);
    case "ReplanWork":
      return carryOutReplanning(app, project, pending, effect);
    case "AnalyzeSpending":
      return carryOutAnalysis(app, project, pending, effect);
    case "AnalyzeLadderEnd":
      return carryOutLadderEndAnalysis(app, project, pending, effect);
    case "RunGates":
      return effect.purpose === "entry"
        ? carryOutEntryGates(app, project, pending)
        : carryOutGates(app, project, pending, effect);
    case "AwaitChecks":
      return carryOutChecks(app, project, pending, effect);
    case "SealStep":
      return carryOutSeal(app, project, pending, effect);
    case "AssessChange":
      return assessWholeChange(app, project, stream, effect.head);
    case "ReviewChange":
      return carryOutReview(app, project, pending, effect);
    case "Integrate": {
      const beforeEntry = await answerBeforeLastGates(app, project, stream, effect.head);
      if (beforeEntry) return { type: "ReportIntegration", outcome: beforeEntry };
      const record = await recordChange(app, project, stream, effect.head);
      if (record) await noteRecord(app, pending, record);
      return {
        type: "ReportIntegration",
        outcome: await app.workspaces.integrate(project, stream, effect.head),
      };
    }
  }
}

async function attemptEffect(
  app: Application,
  pending: PendingEffect,
  giveUpIfPaused: GiveUpIfPaused,
): Promise<AttemptOrWait> {
  try {
    const answer = await carryOutEffect(app, pending, giveUpIfPaused);
    if (answer?.type === "WaitForTrunk") return { kind: "waits", next: answer.next };
    return { kind: "done", answer };
  } catch (error) {
    if (error instanceof WaitGivenUp) throw error;
    return { kind: "failed", why: saidBy(error) };
  }
}

/** The report that an effect is answered with. Nothing for an effect that asked nothing, such as an announcement. */
function makeReportOfEffect(
  pending: PendingEffect,
  result: Attempt,
  agentBegan: boolean,
): StreamCommand | undefined {
  const { effect } = pending;
  if (!("ask" in effect)) return undefined;
  if (result.kind === "done") return result.answer && { ...result.answer, ask: effect.ask };
  const why = keepBeginningOfFailure(result.why);
  const failure = { type: "ReportEffectFailure", ask: effect.ask, why } as const;
  return agentBegan ? failure : { ...failure, agentNotBegun: true };
}

function describeLostEffect(pending: PendingEffect): string {
  return pending.effect.kind === "ReadTrunk"
    ? `The reading of the trunk after the stream ${pending.stream} entered it`
    : `The notice that the stream ${pending.stream} is over`;
}

function tellLost(app: Pick<Application, "troubles">, pending: PendingEffect, why: string): void {
  app.troubles.tell(subjectThatEnded(`the effect ${pending.id}`), [
    `${describeLostEffect(pending)} was given up after ${MAX_EFFECT_ATTEMPTS} tries, spread over the pauses of the policy: ${why}`,
  ]);
}

function takeUpEffectIfStillWanted(
  app: Application,
  pending: PendingEffect,
): Promise<IdsOfPauses | undefined> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) throw new WaitGivenUp();
    // why: a report may stop the queue after the pass read this effect and before this moment; held by "is not carried out when the queue stopped after it was read, and is once the stop is over"
    if (await isHeldByStoppedQueue(tx, pending)) return undefined;
    // why: a pause may be given after the pass read this effect and before this moment; held by "is not carried out when the pause came after the pass read it, and is once the pause is over"
    if (await isEffectHeldByPause(tx, pending)) return undefined;
    await recordThatIntegrationBegan(tx, pending);
    const isStillPending = (await tx.pendingEffects()).some((each) => each.id === pending.id);
    return isStillPending ? readIdsOfPauses(tx, pending.origin) : undefined;
  });
}

const SHORT_ORDERS_TO_REPOSITORY: ReadonlySet<Effect["kind"]> = new Set([
  "SealStep",
  "AssessChange",
  "Integrate",
]);

function isShortOrderThatEnded({ effect }: PendingEffect, { kind }: AttemptOrWait): boolean {
  return kind === "done" && SHORT_ORDERS_TO_REPOSITORY.has(effect.kind);
}

async function recordReport(
  app: Application,
  tx: WorkTransaction,
  { origin, stream }: PendingEffect,
  report: StreamCommand,
): Promise<void> {
  const recorded = await handleCommand(app, tx, systemCommandMeta(app, origin), stream, report);
  if (recorded.kind === "accepted" && recorded.events.some(({ body }) => isCouldNotRun(body)))
    await stopQueueWhenCauseIsShared(app, tx, origin);
}

/**
 * Records what came of carrying out an effect: the report, and that the effect is done, in one
 * transaction. A failure is counted, and the effect stays pending until it failed too many times.
 * It is not tried again before the pause of the policy is over, and the instant is recorded with
 * the count, so a process that starts again waits for it too. An effect of a stream that was told
 * to stop is given up at its first failure: another try could only be refused, and the stream would
 * wait for nothing.
 */
function settleEffect(
  app: Application,
  pending: PendingEffect,
  result: AttemptOrWait,
  giveUpIfPaused: GiveUpIfPaused,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (!isShortOrderThatEnded(pending, result)) await giveUpIfPaused(tx);
    if (result.kind === "waits") return settleWaitForTrunk(tx, pending, result.next);
    if (result.kind === "failed") {
      const failures = await tx.countEffectFailure(pending.id);
      // A stream told to stop waits only for a last word, and its work was told never to start again.
      // Its log is read so that one with an event that cannot be read fails this effect alone.
      const isToldToEnd = isWaitingForLastWord((await logOf(tx, pending.stream)).state);
      if (failures < MAX_EFFECT_ATTEMPTS && !isToldToEnd) {
        await tx.postponeEffect(pending.id, nextEffectTryAt(failures, app.clock.now(), app.policy));
        return;
      }
    }
    const report = makeReportOfEffect(pending, result, await hasAgentBegun(tx, pending));
    if (report) await recordReport(app, tx, pending, report);
    if (!report && result.kind === "failed") tellLost(app, pending, result.why);
    await tx.completeEffect(pending.id);
  });
}

/**
 * Carries out one pending effect. The report and the completion of the effect are recorded in one
 * transaction. If the process dies after the effect ran and before that transaction, the effect is
 * still pending and is asked for again: that is why every effect must give the same result when
 * repeated. The report names the ask of the effect, so the stream takes it only if it still waits
 * for it. An effect that fails waits for the pause of the policy before its next try. One that
 * keeps failing is given up, and the stream is told when it waits for it. When no stream waits for
 * it, that is said as a trouble.
 *
 * An answer that the log of the stream cannot hold, such as a name longer than its field, is a
 * failure of the effect like any other: nothing of it was recorded, so it is counted, and the
 * stream is told why when it lasts. Left as an error, the effect would be carried out for ever.
 */
export async function dispatch(app: Application, pending: PendingEffect): Promise<void> {
  const pausesKnown = await takeUpEffectIfStillWanted(app, pending);
  if (pausesKnown === undefined) return;
  const giveUpIfPaused = giveUpWhen((tx) => isAnswerHeldByPause(tx, pending, pausesKnown));
  const waiting = giveUpLongWaitsOnPause(app, giveUpIfPaused);
  const result = await attemptEffect(waiting, pending, giveUpIfPaused);
  try {
    await settleEffect(app, pending, result, giveUpIfPaused);
  } catch (error) {
    if (!(error instanceof NotRecorded)) throw error;
    await settleEffect(app, pending, { kind: "failed", why: error.message }, giveUpIfPaused);
  }
}
