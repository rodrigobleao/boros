import type { Answer, CommitId, Effect, EffectId, GateOutcome, StreamId } from "@boros/kernel";
import {
  GateNameSchema,
  MAX_GATE_DETAIL_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  readLinesNamedInRefusal,
} from "@boros/kernel";
import { listLinesThatHoldMarks } from "../briefs/marks-told.ts";
import { wasSameWorkAskedAgain } from "../log/history.ts";
import { areStepsInOneCommit } from "../log/steps-in-one-commit.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, MarkLeft, PendingEffect, StoredEvent } from "../ports.ts";
import type { GateSpec, ProjectConfig } from "../project/project.ts";
import { nameRoundInLine } from "../sending/name-of-round.ts";
import type { AwaitedChecks } from "../sending/record-checks-sent.ts";
import { findStuckJobsOfRound } from "../sending/record-stuck-checks.ts";
import { findRoundOrPutOnTrunk } from "../sending/round-at-remote.ts";
import {
  askForTurnOfRound,
  isRoundSentInTurn,
  lookAgainAtLineOfRounds,
  recordSendingInTurn,
  type WaitForTurn,
} from "../sending/wait-for-turn.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { CandidateRefused } from "./candidate.ts";
import { listHeldGates, requestGatesOnCandidate } from "./gate-request.ts";
import type { EndingOfRound } from "./gate-runner.ts";
import { judgeOpenMend } from "./judge-open-mend.ts";
import { refusalByOwnChecks } from "./own-checks.ts";
import { type GateRefusal, remotelyChecked } from "./remote-checks.ts";
import { isFirstWaitForBranchCommit, lastCommitOfBranch } from "./sealed-commit.ts";
import {
  describeRedTrunk,
  findRedTrunkUnderRefusal,
  goOnWaitingForTrunk,
  nameRoundAfterWaits,
  type WaitForTrunk,
} from "./wait-for-trunk.ts";

/** What stands where the start of the output of a gate was cut, so nobody takes the rest for all of it. */
export const MARK_OF_CUT_START = "[the start of the output is not shown]\n";

/** What stands between the first line of the output of a gate and its end, where the middle was cut. */
const GAP_MARK = "[what came between is not shown]\n";

const CUT_END_MARK = "\n[the end of the output is not shown]";

/**
 * The longest first line that is kept when the output is cut: room for the name of a check at a
 * forge, how it ended and its address. A longer one is output like the rest, and no heading.
 */
const MAX_HEADING_CHARS = 300;

/** The name under which boros itself refuses a step whose replanted files still hold conflict marks. */
const MARKS_GATE = GateNameSchema.parse("conflict-marks");

/**
 * The refusal of a step whose replanted files still hold marks. It is certain: the same files give
 * the same answer, so it counts at once, and the agent is told which lines to settle.
 */
function marksRefusal(marks: readonly MarkLeft[]): GateOutcome {
  const detail = [
    "These lines of the files that clashed with the trunk still start with a conflict mark of git:",
    ...listLinesThatHoldMarks(marks),
    "A file may hold more of them than are listed. Settle the whole of each file, keeping what both versions meant, and leave no mark behind.",
  ].join("\n");
  return { kind: "failed", gate: MARKS_GATE, detail, certain: true };
}

/** The name under which boros itself refuses a step of which the workspace gives no candidate. */
const CANDIDATE_GATE = GateNameSchema.parse("candidate");

/**
 * The refusal of a step of which no candidate was taken, in the words of the workspace. It is
 * certain: the same files give the same answer. Anything else that was thrown is no refusal of the
 * work, and goes on as the failure it is.
 */
function untaken(thrown: unknown): GateOutcome {
  if (!(thrown instanceof CandidateRefused)) throw thrown;
  return { kind: "failed", gate: CANDIDATE_GATE, detail: thrown.message, certain: true };
}

export function keepBeginningOfDetail(printed: string): string {
  const detail = replaceLinesThatHoldKeys(printed);
  if (detail.length <= MAX_GATE_DETAIL_CHARS) return detail;
  return `${detail.slice(0, MAX_GATE_DETAIL_CHARS - CUT_END_MARK.length)}${CUT_END_MARK}`;
}

/**
 * A failing check says what failed in its last lines, so the end of its output is what is kept. Its
 * first line is kept too when it is short: a check at a forge says there which check it is, how it
 * ended and where it is seen, and whoever mends the work needs that as much as the end.
 */
function keepHeadingAndEndOfDetail(detail: string, maxChars: number): string {
  if (detail.length <= maxChars) return detail;
  const heading = detail.slice(0, detail.indexOf("\n") + 1);
  const isKept = heading.length > 0 && heading.length <= MAX_HEADING_CHARS;
  const start = isKept ? `${heading}${GAP_MARK}` : MARK_OF_CUT_START;
  return `${start}${detail.slice(start.length - maxChars)}`;
}

export function cutDetailToReportLength<Unrefused extends Exclude<GateOutcome, GateRefusal>>(
  outcome: Unrefused | GateRefusal,
  maxRefusalChars = MAX_GATE_DETAIL_CHARS,
): Unrefused | GateRefusal {
  if (outcome.kind === "passed") return outcome;
  if (outcome.kind === "could_not_run") return { ...outcome, detail: keepBeginningOfDetail(outcome.detail) };
  const detail = keepHeadingAndEndOfDetail(replaceLinesThatHoldKeys(outcome.detail), maxRefusalChars);
  return { ...outcome, detail };
}

/** The refusal of a gate that the project says is certain is reported as one, so it is not asked again. */
export function withCertainty(
  { indexInRound, times: _times, ...notPassed }: Exclude<EndingOfRound, { kind: "passed" }>,
  gates: readonly GateSpec[],
): GateOutcome {
  if (notPassed.kind !== "failed") return notPassed;
  return gates[indexInRound]?.certain ? { ...notPassed, certain: true } : notPassed;
}

function namesOfHeldGates(project: ProjectConfig) {
  return listHeldGates(project).map((gate) => gate.name);
}

export function namingWhatPassed(
  outcome: GateOutcome,
  project: ProjectConfig,
  judged: { readonly commit: CommitId; readonly remote?: true },
): GateOutcome {
  if (outcome.kind !== "passed") return outcome;
  return { ...outcome, ...judged, gates: namesOfHeldGates(project) };
}

type RoundEffect = Extract<Effect, { kind: "RunGates" | "AwaitChecks" }>;

function isRemoteNextAfterLocalGates({ checks }: ProjectConfig, purpose: RoundEffect["purpose"]): boolean {
  return checks !== undefined && (checks.everyStep || purpose !== "step");
}

/**
 * In the workspace, the setup comes first: what the run changed may need installing before it can
 * be checked. In a container the gates get the copy, and the container makes it ready by itself:
 * the setup of the workspace is for the agent, and is no part of it.
 *
 * Before all of that, the files that a replanting left marked are read: one that still holds a mark
 * refuses the step at once, and no gate runs. Nor does one run when the workspace refuses to give a
 * candidate, as when a run made a repository inside it: the step is refused in its words. Once
 * the candidate is taken, boros checks it by itself, for every project: one whose added lines hold
 * a key, or a line too long to check for one, is refused, and nothing of the project runs on it,
 * nothing is copied for a container and nothing of it reaches the remote.
 */
export async function carryOutGates(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  { purpose }: Pick<RoundEffect, "purpose">,
): Promise<Answer> {
  const { stream } = pending;
  const marks = await app.workspaces.marksLeft(project, stream);
  if (marks.length > 0) return { type: "ReportGates", outcome: cutDetailToReportLength(marksRefusal(marks)) };
  const workspace = await app.workspaces.locate(project, stream);
  const ref = { stream, id: pending.id };
  const taken = await app.workspaces.candidate(project, stream, pending.id).catch(untaken);
  if ("kind" in taken) return { type: "ReportGates", outcome: cutDetailToReportLength(taken) };
  const { commit } = taken;
  const refused = await refusalByOwnChecks(app, project, stream, commit);
  if (refused) {
    // why: a file may be named by a key, and the agent has to be told where to look; held by "names the file that holds it also when the name of the file is a key"
    const detail = keepHeadingAndEndOfDetail(refused.detail, MAX_GATE_DETAIL_CHARS);
    return { type: "ReportGates", outcome: { ...refused, detail } };
  }
  const request = await requestGatesOnCandidate(app, project, { ref, workspace }, taken);
  const here = await app.gates.runRound(request);
  if (here.kind !== "passed") {
    const outcome = withCertainty(here, request.gates);
    return { type: "ReportGates", outcome: cutDetailToReportLength(outcome) };
  }
  const mendWent = await judgeOpenMend(app, project, pending, { candidate: commit, request });
  if (mendWent?.kind !== "short" && isRemoteNextAfterLocalGates(project, purpose))
    return { type: "ReportLocalGatesPassed", ...(mendWent && { mendWent }) };
  const passed = { kind: "passed", ...(mendWent && { mendWent }) } as const;
  return { type: "ReportGates", outcome: namingWhatPassed(passed, project, { commit }) };
}

type CommitsForRemoteChecks = { readonly judged: CommitId; readonly sent: CommitId };

type RoundOfRemoteChecks = {
  readonly history: readonly StoredEvent[];
  readonly renewedAs: EffectId | undefined;
  readonly ask: number;
};

async function chooseCandidateForRemoteChecks(
  app: Pick<Application, "workspaces">,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  { history, renewedAs, ask }: RoundOfRemoteChecks,
): Promise<CommitsForRemoteChecks> {
  const isJudgedAnew = renewedAs !== undefined || wasSameWorkAskedAgain(history, ask);
  const judgedHere = isJudgedAnew ? undefined : await app.workspaces.keptCandidate(project, stream);
  const candidate = judgedHere ?? (await app.workspaces.renewCandidate(project, stream, renewedAs ?? id));
  return { judged: candidate, sent: candidate };
}

export async function chooseSealedChangeForRemoteChecks(
  app: Pick<Application, "workspaces">,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  { history, renewedAs }: Omit<RoundOfRemoteChecks, "ask">,
): Promise<CommitsForRemoteChecks> {
  const committed = lastCommitOfBranch(history);
  if (committed === undefined) throw new Error(`No step of the stream ${stream} is sealed.`);
  if (renewedAs === undefined && isFirstWaitForBranchCommit(history, committed))
    return { judged: committed, sent: committed };
  // why: files that were written in the workspace after the seal are in no commit that enters the trunk; held by "holds the sealed files alone, and is another one each time, whatever was written in the workspace since"
  await app.workspaces.prepare(project, stream);
  return { judged: committed, sent: await app.workspaces.renewCandidate(project, stream, renewedAs ?? id) };
}

export async function nameStepsThatWroteRefusedLines(
  app: Pick<Application, "workspaces" | "troubles">,
  project: ProjectConfig,
  stream: StreamId,
  { judged, history }: { readonly judged: CommitId; readonly history: readonly StoredEvent[] },
  refusal: GateRefusal,
): Promise<GateRefusal> {
  const lines = readLinesNamedInRefusal(refusal.detail);
  if (lines.length === 0 || areStepsInOneCommit(history)) return refusal;
  const about = `the steps behind a refusal of the stream ${stream}`;
  const subject = subjectThatEnded(about);
  try {
    const writtenBySteps = await app.workspaces.stepsThatWroteLines(project, stream, judged, lines);
    app.troubles.tell(subject, []);
    return writtenBySteps.length === 0 ? refusal : { ...refusal, writtenBySteps };
  } catch (failure) {
    app.troubles.tell(subject, [
      `${about} could not be looked up, and the refusal is told without them: ${saidBy(failure)}`,
    ]);
    return refusal;
  }
}

export async function carryOutChecks(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  { purpose, ask, roundOwed }: AwaitedChecks,
): Promise<Answer | WaitForTrunk | WaitForTurn | undefined> {
  if (!project.checks) {
    return { type: "ReportGates", outcome: { kind: "passed", gates: namesOfHeldGates(project) } };
  }
  const { stream } = pending;
  const { history, checks } = await app.store.transaction(async (tx) => ({
    history: await tx.eventsOf(stream),
    checks: await tx.checksOnTrunkOf(pending.origin),
  }));
  const waitedFor = checks.find(({ waiting }) => waiting.includes(pending.id));
  if (waitedFor) return goOnWaitingForTrunk(app, project, waitedFor);
  const round = nameRoundInLine(app, pending, checks);
  const turn = await askForTurnOfRound(app, project, pending, { round, purpose, ask, roundOwed, history });
  if (turn?.kind === "left_line") return undefined;
  const isFirstLook = pending.retryAt === undefined;
  if (turn?.kind === "waits" && !isFirstLook) return lookAgainAtLineOfRounds(app);
  const renewedAs = nameRoundAfterWaits(app, pending, checks);
  const chooseCommits =
    purpose === "change" ? chooseSealedChangeForRemoteChecks : chooseCandidateForRemoteChecks;
  const { judged, sent } = await chooseCommits(app, project, pending, { history, renewedAs, ask });
  const waited = { candidate: sent, checksOnTrunk: checks };
  const sentOnTrunk = await findRoundOrPutOnTrunk(app, project, stream, waited);
  const sending = { round, purpose, ask, commit: sentOnTrunk };
  const there = await remotelyChecked(
    app,
    project,
    stream,
    sentOnTrunk,
    () => recordSendingInTurn(app, pending, turn, sending),
    findStuckJobsOfRound(app, pending, sending),
  );
  if (there.kind === "not_awaited") return undefined;
  if (there.kind === "waits_for_turn") return lookAgainAtLineOfRounds(app);
  const isWholeChangeRefused = there.kind === "failed" && purpose !== "step";
  const answered = isWholeChangeRefused
    ? await nameStepsThatWroteRefusedLines(app, project, stream, { judged: sentOnTrunk, history }, there)
    : there;
  const takesTurnInLine = isRoundSentInTurn(app, { purpose, roundOwed });
  const refused = { sent, judged: sentOnTrunk, history, takesTurnInLine };
  const trunk =
    answered.kind === "failed"
      ? await findRedTrunkUnderRefusal(app, project, pending, { refusal: answered, ...refused })
      : undefined;
  if (trunk?.kind === "waits") return trunk.wait;
  const named = namingWhatPassed(answered, project, { commit: judged, remote: true });
  const toldOfTrunk = trunk?.kind === "red_before_stream" ? `\n${describeRedTrunk(trunk.red)}` : "";
  const outcome = cutDetailToReportLength(named, MAX_REMOTE_REFUSAL_DETAIL_CHARS - toldOfTrunk.length);
  if (outcome.kind !== "failed") return { type: "ReportGates", outcome };
  return { type: "ReportGates", outcome: { ...outcome, detail: `${outcome.detail}${toldOfTrunk}` } };
}
