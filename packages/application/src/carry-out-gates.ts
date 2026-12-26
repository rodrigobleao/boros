import type { Answer, CommitId, GateOutcome } from "@boros/kernel";
import { GateNameSchema, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { CandidateRefused } from "./candidate.ts";
import { isStreamJustResumed } from "./history.ts";
import { refusalByOwnChecks } from "./own-checks.ts";
import type { Application, MarkLeft, PendingEffect } from "./ports.ts";
import type { GateSpec, ProjectConfig } from "./project.ts";
import { type GateRefusal, remotelyChecked } from "./remote-checks.ts";

/** What stands where the start of the output of a gate was cut, so nobody takes the rest for all of it. */
const CUT_MARK = "[the start of the output is not shown]\n";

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
  const lines = marks.map((mark) => `${mark.path}, line ${mark.line}: ${mark.text}`);
  const detail = [
    "These lines of the files that clashed with the trunk still start with a conflict mark of git:",
    ...lines,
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

export function keepBeginningOfDetail(detail: string): string {
  if (detail.length <= MAX_GATE_DETAIL_CHARS) return detail;
  return `${detail.slice(0, MAX_GATE_DETAIL_CHARS - CUT_END_MARK.length)}${CUT_END_MARK}`;
}

/**
 * A failing check says what failed in its last lines, so the end of its output is what is kept. Its
 * first line is kept too when it is short: a check at a forge says there which check it is, how it
 * ended and where it is seen, and whoever mends the work needs that as much as the end.
 */
export function cutDetailToReportLength<Unrefused extends Exclude<GateOutcome, GateRefusal>>(
  outcome: Unrefused | GateRefusal,
): Unrefused | GateRefusal {
  if (outcome.kind === "passed" || outcome.detail.length <= MAX_GATE_DETAIL_CHARS) return outcome;
  const { detail } = outcome;
  if (outcome.kind === "could_not_run") return { ...outcome, detail: keepBeginningOfDetail(detail) };
  // Nothing, for output of one line: no line ends in it.
  const heading = detail.slice(0, detail.indexOf("\n") + 1);
  const isKept = heading.length > 0 && heading.length <= MAX_HEADING_CHARS;
  const start = isKept ? `${heading}${GAP_MARK}` : CUT_MARK;
  return { ...outcome, detail: `${start}${detail.slice(start.length - MAX_GATE_DETAIL_CHARS)}` };
}

/** The refusal of a gate that the project says is certain is reported as one, so it is not asked again. */
function withCertainty(outcome: GateOutcome, gates: readonly GateSpec[]): GateOutcome {
  if (outcome.kind !== "failed") return outcome;
  const refusing = gates.find((gate) => gate.name === outcome.gate);
  return refusing?.certain ? { ...outcome, certain: true } : outcome;
}

function namesOfProjectGates({ gates }: ProjectConfig) {
  return gates.map((gate) => gate.name);
}

function namingWhatPassed(
  outcome: GateOutcome,
  project: ProjectConfig,
  judged: { readonly commit: CommitId; readonly remote?: true },
): GateOutcome {
  if (outcome.kind !== "passed") return outcome;
  return { kind: "passed", ...judged, gates: namesOfProjectGates(project) };
}

/**
 * Runs the gates of a project on the work of a stream, and reports how they ended. Those are the
 * gates of this machine. When they pass and the project has checks at its remote, the round is not
 * over: the report says that those checks are next, and `carryOutChecks` waits for them. They come
 * after the gates because the gates are the cheap ones.
 *
 * The round judges one candidate, taken before anything of it runs: the gates are told what it
 * changes, a container gets a copy of its files, and the checks at the remote are sent that commit.
 * Sealing commits the same candidate and throws away what a gate or a setup command wrote in the
 * workspace meanwhile, so nothing is committed behind the back of the gates.
 *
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
): Promise<Answer> {
  const { stream } = pending;
  const marks = await app.workspaces.marksLeft(project, stream);
  if (marks.length > 0) return { type: "ReportGates", outcome: cutDetailToReportLength(marksRefusal(marks)) };
  const workspace = await app.workspaces.locate(project, stream);
  const ref = { stream, id: pending.id };
  const { repository, environment, container } = project;
  const taken = await app.workspaces.candidate(project, stream, pending.id).catch(untaken);
  if ("kind" in taken) return { type: "ReportGates", outcome: cutDetailToReportLength(taken) };
  const { commit, patch } = taken;
  const refused = await refusalByOwnChecks(app, project, stream, commit);
  if (refused) return { type: "ReportGates", outcome: cutDetailToReportLength(refused) };
  // In a container the setup of the workspace is no part of what runs: the container readies its copy.
  const gates = container ? project.gates : [...project.setup, ...project.gates];
  const inContainer = container
    ? { inContainer: { container, tree: await app.workspaces.export(project, stream, commit) } }
    : {};
  const here = await app.gates.run({ ref, workspace, repository, gates, environment, patch, ...inContainer });
  if (here.kind === "passed" && project.checks) return { type: "ReportLocalGatesPassed" };
  const outcome = namingWhatPassed(withCertainty(here, gates), project, { commit });
  return { type: "ReportGates", outcome: cutDetailToReportLength(outcome) };
}

/**
 * Waits for the checks at the remote of a project, once the gates of this machine passed, and
 * reports how they ended: the end of the same round. Nothing runs on this machine meanwhile.
 *
 * They judge the candidate that those gates judged, which the repository keeps, whatever was
 * written in the workspace since. Asked again after a crash it is the same commit. A stream that
 * stopped meanwhile and was taken up again sends the same files as a new commit, so a forge that
 * left the one before unjudged judges them afresh.
 *
 * A project whose file names no checks any more has none to wait for.
 */
export async function carryOutChecks(
  app: Application,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
): Promise<Answer> {
  if (!project.checks) {
    return { type: "ReportGates", outcome: { kind: "passed", gates: namesOfProjectGates(project) } };
  }
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const judgedHere = isStreamJustResumed(history)
    ? undefined
    : await app.workspaces.keptCandidate(project, stream);
  const commit = judgedHere ?? (await app.workspaces.renewCandidate(project, stream, id));
  const there = await remotelyChecked(app, project, stream, commit);
  const outcome = namingWhatPassed(there, project, { commit, remote: true });
  return { type: "ReportGates", outcome: cutDetailToReportLength(outcome) };
}
