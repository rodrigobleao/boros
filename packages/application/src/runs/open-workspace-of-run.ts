import { type Continuation, decideStartAfterLosses, type Effect, type StartOfRun } from "@boros/kernel";
import type { LostStartOfWork } from "../agent/lost-start.ts";
import type { StartAfterLosses, WorkInCleanFolder } from "../briefs/earlier-tries-told.ts";
import { openWorkspaceOnCurrentTrunk } from "../briefs/newer-trunk.ts";
import type { Application, PendingEffect, StoredEvent, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { listLossesOfEarlierRuns } from "./losses-of-step.ts";

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

export type RunToOpen = {
  readonly project: ProjectConfig;
  readonly pending: PendingEffect;
  readonly effect: RunEffect;
  readonly history: readonly StoredEvent[];
  readonly needsCurrentTrunk: boolean;
  readonly lostStarts: readonly Pick<LostStartOfWork, "ending">[];
};

export type OpenedForRun = {
  readonly workspace: WorkspaceRef;
  readonly afterLosses: StartAfterLosses | undefined;
};

type Opener = Pick<Application, "workspaces">;

function isAskedToGoOn(continues: Continuation | undefined): boolean {
  return continues !== undefined && (continues.interrupted || continues.faultOutside !== undefined);
}

function decideStartOfRun({ history, lostStarts, effect }: RunToOpen): StartOfRun {
  const losses = {
    ofEarlierRuns: listLossesOfEarlierRuns(history),
    ofThisRun: lostStarts.map(({ ending }) => ending),
  };
  return decideStartAfterLosses(losses, isAskedToGoOn(effect.continues));
}

function openWorkspaceAsAsked(app: Opener, run: RunToOpen): Promise<WorkspaceRef> {
  const { project, needsCurrentTrunk } = run;
  const { stream } = run.pending;
  const { continues } = run.effect;
  if (isAskedToGoOn(continues)) return app.workspaces.reopen(project, stream);
  if (!continues || continues.clean) return app.workspaces.prepare(project, stream);
  if (continues.feedback?.kind === "conflict") return app.workspaces.replant(project, stream);
  if (needsCurrentTrunk) return openWorkspaceOnCurrentTrunk(app, project, stream);
  return app.workspaces.reopen(project, stream);
}

async function isCommittedWorkLooseInFolder(
  { workspaces }: Opener,
  { project, pending: { stream } }: RunToOpen,
): Promise<boolean> {
  const commitOfTrunk = await workspaces.trunkCommitUnder(project, stream);
  return commitOfTrunk === (await workspaces.streamHead(project, stream));
}

function wasStepSealed({ history, effect }: RunToOpen): boolean {
  const last = history.findLast(
    ({ body }) =>
      body.type === "StreamReplanned" || (body.type === "StepSealed" && body.step === effect.step),
  );
  return last?.body.type === "StepSealed";
}

async function findWorkInCleanFolder(app: Opener, run: RunToOpen): Promise<WorkInCleanFolder> {
  if (run.effect.continues?.feedback?.kind === "conflict") return "work_put_on_trunk";
  if (!run.history.some(({ body }) => body.type === "StepSealed")) return "none_of_the_step";
  // why: work that was put on the trunk is in no commit of the branch until it is sealed again, and a folder prepared then would lose all of it; held by "keeps the work of every step when the run answers a gate that refused the settled clash"
  if (await isCommittedWorkLooseInFolder(app, run)) return "work_put_on_trunk";
  return wasStepSealed(run) ? "committed_work" : "none_of_the_step";
}

async function clearWorkspaceForCleanStart(
  app: Opener,
  { project, pending: { stream }, needsCurrentTrunk }: RunToOpen,
  startedFrom: WorkInCleanFolder,
): Promise<WorkspaceRef> {
  if (startedFrom === "work_put_on_trunk") return app.workspaces.replant(project, stream);
  const prepared = await app.workspaces.prepare(project, stream);
  return needsCurrentTrunk ? openWorkspaceOnCurrentTrunk(app, project, stream) : prepared;
}

export async function openWorkspaceOfRun(
  app: Opener,
  run: RunToOpen,
  wasEndedForNow: boolean,
): Promise<OpenedForRun> {
  const start = decideStartOfRun(run);
  const reopenWorkspaceAsLeft = () => app.workspaces.reopen(run.project, run.pending.stream);
  // why: a pause that ended the setup before the run leaves its work in the folder, and the round goes on from the gate it ended; held by "finds its workspace as it was left too when the pause ended the setup before it"
  if (start.kind === "as_asked" && wasEndedForNow)
    return { workspace: await reopenWorkspaceAsLeft(), afterLosses: undefined };
  if (start.kind === "as_asked")
    return { workspace: await openWorkspaceAsAsked(app, run), afterLosses: undefined };
  const workspace = await reopenWorkspaceAsLeft();
  if (start.kind === "goes_on" && !start.hasStartedClean)
    return { workspace, afterLosses: { kind: "goes_on" } };
  const { kind } = start;
  const startedFrom = await findWorkInCleanFolder(app, run);
  if (kind === "goes_on") return { workspace, afterLosses: { kind, startedFrom } };
  const cleared = await clearWorkspaceForCleanStart(app, run, startedFrom);
  return { workspace: cleared, afterLosses: { kind, startedFrom } };
}
