import type { Answer, GateOutcome } from "@boros/kernel";
import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import type { Application, PendingEffect } from "./ports.ts";
import type { GateSpec, ProjectConfig } from "./project.ts";
import { remotelyChecked } from "./remote-checks.ts";

/** What stands where the start of the output of a gate was cut, so nobody takes the rest for all of it. */
const CUT_MARK = "[the start of the output is not shown]\n";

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
 * In the workspace, the setup comes first: what the run changed may need installing before it can
 * be checked. In a container the gates get a copy of what sealing would commit, and the container
 * makes that copy ready by itself: the setup of the workspace is for the agent, and is no part of it.
 *
 * Either way the gates are told what the stream changes, as it is right now: a gate may judge the
 * lines that changed and leave the rest of the project alone.
 */
export async function carryOutGates(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<Answer> {
  const { stream } = pending;
  const workspace = await app.workspaces.locate(project, stream);
  const ref = { stream, id: pending.id };
  const { environment, container } = project;
  const patch = await app.workspaces.patch(project, stream);
  // In a container the setup of the workspace is no part of what runs: the container readies its copy.
  const gates = container ? project.gates : [...project.setup, ...project.gates];
  const inContainer = container
    ? { inContainer: { container, tree: await app.workspaces.export(project, stream) } }
    : {};
  const here = await app.gates.run({ ref, workspace, gates, environment, patch, ...inContainer });
  // The checks at the remote come after the gates of this machine, which are the cheap ones, passed.
  const there = here.kind === "passed" && project.checks;
  const outcome = there ? await remotelyChecked(app, project, stream) : withCertainty(here, gates);
  return { type: "ReportGates", outcome: withTail(outcome) };
}
