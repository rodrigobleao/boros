import type { CommitId, GateOutcome, Place, StreamId } from "@boros/kernel";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";

export type GateRefusal = Extract<GateOutcome, { kind: "failed" }>;

export type TrunkJudgement = { readonly kind: "passed"; readonly standsOn?: Place } | GateRefusal;

/**
 * Checks that run where the remote of a project is, and not on this machine: the ones that a forge
 * runs on every commit it is sent. They cost this machine nothing, so streams that work at the same
 * time do not wait for each other's checks.
 */
export interface RemoteChecks {
  /**
   * Waits until the checks of a commit that was taken to the remote have ended, and says how, the
   * way a gate does: passed, or the name of a check that refused the work and what is known of
   * why. A check whose name is longer than a gate name holds is named by its start, with the mark
   * of a cut, and the detail says its name whole. A commit that nothing judged is not refused:
   * when no check was started for it, the forge ended one before it judged the work and runs it
   * no more, or one ran and said that it could tell nothing about the change, the question fails.
   * Asked again about the same commit, as after a crash, it starts nothing over and answers the
   * same.
   */
  judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome>;

  judgeTrunk(project: ProjectConfig, commit: CommitId): Promise<TrunkJudgement>;
}

export async function remotelyChecked(
  app: Pick<Application, "workspaces" | "checks">,
  project: ProjectConfig,
  stream: StreamId,
  judged: CommitId,
): Promise<GateOutcome> {
  if (await app.workspaces.hasFilesPassedByRemoteChecks(project, stream, judged)) return { kind: "passed" };
  await app.workspaces.offer(project, stream, judged);
  const outcome = await app.checks.judge(project, judged);
  if (outcome.kind === "passed") {
    await app.workspaces.keepFilesPassedByRemoteChecks(project, stream, judged);
  }
  if (outcome.kind !== "failed" || outcome.certain !== undefined) return outcome;
  const { gate } = outcome;
  const isCertain = project.checks?.certain.some((name) => isCheckCoveredByCertainName(gate, name));
  return isCertain ? { ...outcome, certain: true } : outcome;
}

export function isCheckCoveredByCertainName(checkName: string, certainName: string): boolean {
  return checkName === certainName || checkName.startsWith(`${certainName} `);
}
