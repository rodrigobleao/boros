import type { Answer, GateOutcome } from "@boros/kernel";
import { GateNameSchema, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import type { Application, MarkLeft, PendingEffect } from "./ports.ts";
import type { GateSpec, ProjectConfig } from "./project.ts";
import { remotelyChecked } from "./remote-checks.ts";

/** What stands where the start of the output of a gate was cut, so nobody takes the rest for all of it. */
const CUT_MARK = "[the start of the output is not shown]\n";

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

/** A failing check says what failed in its last lines, so the end of its output is what is kept. */
function withTail(outcome: GateOutcome): GateOutcome {
  if (outcome.kind === "passed" || outcome.detail.length <= MAX_GATE_DETAIL_CHARS) return outcome;
  const kept = outcome.detail.slice(CUT_MARK.length - MAX_GATE_DETAIL_CHARS);
  return { ...outcome, detail: `${CUT_MARK}${kept}` };
}

/** The refusal of a gate that the project says is certain is reported as one, so it is not asked again. */
function withCertainty(outcome: GateOutcome, gates: readonly GateSpec[]): GateOutcome {
  // unobservable: only the types need it, since a round that passed names no gate and finds none
  if (outcome.kind === "passed") return outcome;
  const refusing = gates.find((gate) => gate.name === outcome.gate);
  return refusing?.certain ? { ...outcome, certain: true } : outcome;
}

/**
 * Runs the gates of a project on the work of a stream, and reports how they ended.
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
 * refuses the step at once, and no gate runs.
 */
export async function carryOutGates(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<Answer> {
  const { stream } = pending;
  const marks = await app.workspaces.marksLeft(project, stream);
  if (marks.length > 0) return { type: "ReportGates", outcome: withTail(marksRefusal(marks)) };
  const workspace = await app.workspaces.locate(project, stream);
  const ref = { stream, id: pending.id };
  const { environment, container } = project;
  const { commit, patch } = await app.workspaces.candidate(project, stream, pending.id);
  // In a container the setup of the workspace is no part of what runs: the container readies its copy.
  const gates = container ? project.gates : [...project.setup, ...project.gates];
  const inContainer = container
    ? { inContainer: { container, tree: await app.workspaces.export(project, stream, commit) } }
    : {};
  const here = await app.gates.run({ ref, workspace, gates, environment, patch, ...inContainer });
  // The checks at the remote come after the gates of this machine, which are the cheap ones, passed.
  const there = here.kind === "passed" && project.checks;
  const outcome = there ? await remotelyChecked(app, project, stream, commit) : withCertainty(here, gates);
  return { type: "ReportGates", outcome: withTail(outcome) };
}
