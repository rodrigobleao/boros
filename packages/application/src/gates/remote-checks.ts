import type { CommitId, GateOutcome, Place, StreamId } from "@boros/kernel";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export type GateRefusal = Extract<GateOutcome, { kind: "failed" }>;

export type TrunkJudgement = { readonly kind: "passed"; readonly standsOn?: Place } | GateRefusal;

export interface RemoteChecks {
  judge(project: ProjectConfig, commit: CommitId, isGivenUp?: IsWaitGivenUp): Promise<GateOutcome>;

  judgeTrunk(project: ProjectConfig, commit: CommitId, isGivenUp?: IsWaitGivenUp): Promise<TrunkJudgement>;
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
