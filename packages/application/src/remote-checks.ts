import type { CommitId, GateOutcome, StreamId } from "@boros/kernel";
import type { Application } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";

/**
 * Checks that run where the remote of a project is, and not on this machine: the ones that a forge
 * runs on every commit it is sent. They cost this machine nothing, so streams that work at the same
 * time do not wait for each other's checks.
 */
export interface RemoteChecks {
  /**
   * Waits until the checks of a commit that was taken to the remote have ended, and says how, the
   * way a gate does: passed, or the name of a check that refused the work and what is known of
   * why. A commit that no check was started for is refused too, since nothing judged it. Asked
   * again about the same commit, as after a crash, it starts nothing over and answers the same.
   */
  judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome>;
}

/**
 * What the remote checks say of the work of a stream as it is now. The work is taken to the remote
 * first, as a commit on a branch of its own there, which is no part of the trunk. A check that the
 * project says is certain is reported as such, so its refusal is not asked again.
 */
export async function remotelyChecked(
  app: Pick<Application, "workspaces" | "checks">,
  project: ProjectConfig,
  stream: StreamId,
): Promise<GateOutcome> {
  const offered = await app.workspaces.offer(project, stream);
  const outcome = await app.checks.judge(project, offered);
  if (outcome.kind === "failed" && project.checks?.certain.includes(outcome.gate)) {
    return { ...outcome, certain: true };
  }
  return outcome;
}
