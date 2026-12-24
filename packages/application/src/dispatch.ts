import {
  type Answer,
  type Change,
  CommandIdSchema,
  type CommandMeta,
  type CommitId,
  type Effect,
  MAX_CHANGED_PATH_CHARS,
  MAX_CHANGED_PATHS,
  MAX_SUMMARY_CHARS,
  nextEffectTryAt,
  type Place,
  type StreamCommand,
  type TrunkOutcome,
} from "@boros/kernel";
import { carryOutDiagnosis } from "./carry-out-diagnosis.ts";
import { carryOutGates } from "./carry-out-gates.ts";
import { carryOutPlanning } from "./carry-out-planning.ts";
import { carryOutReplanning } from "./carry-out-replanning.ts";
import { carryOutReview } from "./carry-out-review.ts";
import { carryOutRun } from "./carry-out-run.ts";
import { closeRecord, recordChange } from "./change-record.ts";
import { type CommandResult, handleCommand, NotRecorded } from "./handle-command.ts";
import { madeBy } from "./history.ts";
import { logOf } from "./log.ts";
import { noticeOf } from "./notice.ts";
import type { Application, Origin, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { saidBy } from "./troubles.ts";

/**
 * How many times carrying out an effect may fail before boros gives it up and tells the stream.
 * An adapter that still fails after the pauses of the policy between three tries is not having a
 * bad moment.
 */
const MAX_EFFECT_ATTEMPTS = 3;

type Attempt =
  | { readonly kind: "done"; readonly answer: Answer | undefined }
  | { readonly kind: "failed"; readonly why: string };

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

/** A command that boros issues by itself, on behalf of the organization and project of the stream. */
export function systemCommandMeta(app: Pick<Application, "clock" | "ids">, origin: Origin): CommandMeta {
  return {
    id: CommandIdSchema.parse(app.ids.next()),
    organization: origin.organization,
    project: origin.project,
    actor: { kind: "system" },
    issuedAt: app.clock.now(),
  };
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

/**
 * What the checks at the remote say of the trunk at the commit that took a change: the trunk as the
 * remote holds it after the entry. A question that nothing answered, as when no check judged the
 * commit, is the trunk unread, and the effect does not fail for it.
 */
async function trunkAt(app: Application, project: ProjectConfig, commit: CommitId): Promise<TrunkOutcome> {
  try {
    const outcome = await app.checks.judge(project, commit);
    if (outcome.kind === "passed") return outcome;
    return { kind: "refused", gate: outcome.gate, detail: outcome.detail };
  } catch (error) {
    return { kind: "unread", why: saidBy(error).slice(0, MAX_SUMMARY_CHARS) };
  }
}

/**
 * Reads the trunk after a stream entered it, and tells the stream what was read, at which reading.
 * It is no report: a merged stream waits for nothing, and takes a reading once however many times
 * it is told. A project with no checks at its remote has nothing to read the trunk with.
 */
async function readTrunk(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: Extract<Effect, { kind: "ReadTrunk" }>,
): Promise<undefined> {
  if (!project.checks) return undefined;
  const outcome = await trunkAt(app, project, effect.commit);
  const meta = systemCommandMeta(app, pending.origin);
  const { commit, reading } = effect;
  await app.store.transaction((tx) =>
    handleCommand(app, tx, meta, pending.stream, { type: "ReportTrunk", commit, reading, outcome }),
  );
  return undefined;
}

/** Carries out one effect through the ports, and says what it found. An announcement finds nothing. */
async function perform(app: Application, pending: PendingEffect): Promise<Answer | undefined> {
  const project = app.projects.find(pending.origin.project);
  if (!project) throw new Error(`The project ${pending.origin.project} is not registered.`);
  const { effect, stream } = pending;
  switch (effect.kind) {
    case "Announce":
      return announce(app, project, pending);
    case "ReadTrunk":
      return readTrunk(app, project, pending, effect);
    case "PlanWork":
      return carryOutPlanning(app, project, pending, effect);
    case "ExecuteRun":
      return carryOutRun(app, project, pending, effect);
    case "DiagnoseStep":
      return carryOutDiagnosis(app, project, pending, effect);
    case "ReplanWork":
      return carryOutReplanning(app, project, pending, effect);
    case "RunGates":
      return carryOutGates(app, project, pending);
    case "SealStep": {
      const { step, attempt, title } = effect;
      const by = await app.store.transaction(async (tx) => madeBy(await tx.eventsOf(stream), step));
      const label = { ask: effect.ask, step, attempt, title, ...(by === undefined ? {} : { madeBy: by }) };
      return { type: "ReportSeal", commit: await app.workspaces.seal(project, stream, label) };
    }
    case "AssessChange": {
      const change = await app.workspaces.changes(project, stream, effect.head);
      return { type: "ReportChange", change: runByGates(project, withinLimits(change)) };
    }
    case "ReviewChange":
      return carryOutReview(app, project, pending, effect);
    case "Integrate": {
      const record = await recordChange(app, project, stream, effect.head);
      if (record) await noteRecord(app, pending, record);
      return {
        type: "ReportIntegration",
        outcome: await app.workspaces.integrate(project, stream, effect.head),
      };
    }
  }
}

async function attempt(app: Application, pending: PendingEffect): Promise<Attempt> {
  try {
    return { kind: "done", answer: await perform(app, pending) };
  } catch (error) {
    return { kind: "failed", why: saidBy(error) };
  }
}

/** The report that an effect is answered with. Nothing for an effect that asked nothing, such as an announcement. */
function reportOf(pending: PendingEffect, result: Attempt): StreamCommand | undefined {
  const { effect } = pending;
  if (!("ask" in effect)) return undefined;
  if (result.kind === "failed") {
    return { type: "ReportEffectFailure", ask: effect.ask, why: result.why.slice(0, MAX_SUMMARY_CHARS) };
  }
  return result.answer === undefined ? undefined : { ...result.answer, ask: effect.ask };
}

/** What an effect that asks nothing is, in the words of the trouble that says it was given up. */
function lostOf(pending: PendingEffect): string {
  return pending.effect.kind === "ReadTrunk"
    ? `The reading of the trunk after the stream ${pending.stream} entered it`
    : `The notice that the stream ${pending.stream} is over`;
}

/**
 * Says that an effect was given up which asked nothing, so that no stream is told of it: the
 * notice that a stream is over, or the reading of the trunk after it. Nothing else would ever say
 * that it was lost, or why. It is a trouble of that one effect, which stays given up: it is said once.
 */
function tellLost(app: Pick<Application, "troubles">, pending: PendingEffect, why: string): void {
  app.troubles.tell(`the effect ${pending.id}`, [
    `${lostOf(pending)} was given up after ${MAX_EFFECT_ATTEMPTS} tries, spread over the pauses of the policy: ${why}`,
  ]);
}

/** Whether an effect still waits to be carried out. One that a cancelled stream gave up does not. */
function isWanted(app: Application, pending: PendingEffect): Promise<boolean> {
  return app.store.transaction(async (tx) =>
    (await tx.pendingEffects()).some((each) => each.id === pending.id),
  );
}

/**
 * Records what came of carrying out an effect: the report, and that the effect is done, in one
 * transaction. A failure is counted, and the effect stays pending until it failed too many times.
 * It is not tried again before the pause of the policy is over, and the instant is recorded with
 * the count, so a process that starts again waits for it too. An effect of a stream that was told
 * to stop is given up at its first failure: another try could only be refused, and the stream would
 * wait for nothing.
 */
function settle(app: Application, pending: PendingEffect, result: Attempt): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (result.kind === "failed") {
      const failures = await tx.countEffectFailure(pending.id);
      // A stream told to stop waits only for a last word, and its work was told never to start again.
      // Its log is read so that one with an event that cannot be read fails this effect alone.
      const stopping = (await logOf(tx, pending.stream)).state.status === "stopping";
      if (failures < MAX_EFFECT_ATTEMPTS && !stopping) {
        await tx.postponeEffect(pending.id, nextEffectTryAt(failures, app.clock.now(), app.policy));
        return;
      }
    }
    const report = reportOf(pending, result);
    if (report) await handleCommand(app, tx, systemCommandMeta(app, pending.origin), pending.stream, report);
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
  if (!(await isWanted(app, pending))) return;
  const result = await attempt(app, pending);
  try {
    await settle(app, pending, result);
  } catch (error) {
    if (!(error instanceof NotRecorded)) throw error;
    await settle(app, pending, { kind: "failed", why: error.message });
  }
}
