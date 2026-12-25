import type { CommitId, GateOutcome, StreamId } from "@boros/kernel";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";

export type CommitStanding =
  | { readonly kind: "passed" }
  | { readonly kind: "refused"; readonly check: string; readonly runs: number }
  | { readonly kind: "unfinished" }
  | { readonly kind: "none" };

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
  standing(project: ProjectConfig, commit: CommitId): Promise<CommitStanding>;
}

/**
 * What the remote checks say of a candidate of a stream. They judge it as it would be in the trunk
 * as the remote holds it now, so that what the trunk cured since the stream left it is no reason to
 * refuse the work.
 *
 * How that commit stands at the remote is asked first, each time and of the remote itself. When its
 * checks passed there already, the work passes at once: nothing is taken to the remote and nothing
 * is waited for. Otherwise the commit is taken to the remote, on a branch of its own there, which is
 * no part of the trunk, and judged. A check that the project says is certain is reported as such, so
 * its refusal is not asked again.
 */
export async function remotelyChecked(
  app: Pick<Application, "workspaces" | "checks">,
  project: ProjectConfig,
  stream: StreamId,
  candidate: CommitId,
): Promise<GateOutcome> {
  const judged = await app.workspaces.onTrunk(project, stream, candidate);
  const standing = await app.checks.standing(project, judged);
  if (standing.kind === "passed") return { kind: "passed" };
  await app.workspaces.offer(project, stream, judged);
  const outcome = await app.checks.judge(project, judged);
  if (outcome.kind === "failed" && project.checks?.certain.includes(outcome.gate)) {
    return { ...outcome, certain: true };
  }
  return outcome;
}
