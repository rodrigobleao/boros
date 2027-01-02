import {
  type CommitId,
  type EffectId,
  type GateOutcome,
  type Instant,
  InstantSchema,
  type Place,
  type StreamId,
} from "@boros/kernel";
import { z } from "zod";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { CheckOnTrunk } from "../merge/check-on-trunk.ts";
import type { Application, Awaitable, Origin } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { NotSent } from "../sending/wait-for-turn.ts";

export const WHY_CHECK_DID_NOT_RUN = ["no_machine", "cancelled"] as const;

const name = z.string();

export const ScheduledCheckSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed"), name }),
  z.object({ kind: z.literal("refused"), name }),
  z.object({ kind: z.literal("did_not_run"), name, why: z.enum(WHY_CHECK_DID_NOT_RUN) }),
  z.object({ kind: z.literal("not_ended"), name }),
  z.object({ kind: z.literal("not_found"), name }),
]);
export type ScheduledCheck = z.infer<typeof ScheduledCheckSchema>;

export type ScheduleAskedAbout = {
  readonly names: readonly string[];
  readonly since: Instant;
  readonly until: Instant;
};

export type GateRefusal = Extract<GateOutcome, { kind: "failed" }>;

export type TrunkJudgement = { readonly kind: "passed"; readonly standsOn?: Place } | GateRefusal;

type WaitingJob = { readonly id: string; readonly name: string };

export type JobsOfCommit =
  | { readonly kind: "not_listed" }
  | {
      readonly kind: "job_waits";
      readonly waiting: readonly [WaitingJob, ...WaitingJob[]];
      readonly running: number;
    }
  | { readonly kind: "no_job_waits"; readonly running: number };

export type HearAnsweredLook = () => Awaitable<void>;

export type FindStuckJobs = (jobs: JobsOfCommit) => Awaitable<readonly string[]>;

export interface RemoteChecks {
  judge(
    project: ProjectConfig,
    commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
    findStuckJobs?: FindStuckJobs,
  ): Promise<GateOutcome>;

  judgeTrunk(
    project: ProjectConfig,
    commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
  ): Promise<TrunkJudgement>;

  readJobsOfCommit(project: ProjectConfig, commit: CommitId): Promise<JobsOfCommit>;

  listScheduledChecks(project: ProjectConfig, asked: ScheduleAskedAbout): Promise<ScheduledCheck[]>;
}

export interface RoundsAtRemote {
  findOfferedRound(
    project: ProjectConfig,
    stream: StreamId,
    candidate: CommitId,
  ): Promise<CommitId | undefined>;
  offerTrunk(project: ProjectConfig, trunk: CommitId, round: EffectId): Promise<CommitId>;
}

export interface CheckOnTrunkKeeper {
  keepCheckOnTrunk(check: CheckOnTrunk): Awaitable<void>;
  checksOnTrunkOf(origin: Origin): Awaitable<CheckOnTrunk[]>;
}

export class ForgeGaveNoAnswer extends Error {}

export const ForgeSilenceSchema = z.object({ since: InstantSchema, firstFailure: z.string() }).readonly();
export type ForgeSilence = z.infer<typeof ForgeSilenceSchema>;

export async function remotelyChecked<Unsent extends NotSent = NotSent>(
  app: Pick<Application, "workspaces" | "checks">,
  project: ProjectConfig,
  stream: StreamId,
  judged: CommitId,
  recordSending?: () => Promise<Unsent | undefined>,
): Promise<GateOutcome | Unsent> {
  if (await app.workspaces.hasFilesPassedByRemoteChecks(project, stream, judged)) return { kind: "passed" };
  const notSent = await recordSending?.();
  if (notSent) return notSent;
  await app.workspaces.offer(project, stream, judged);
  const outcome = await app.checks.judge(project, judged);
  if (outcome.kind === "could_not_run") return outcome;
  const trunkUnder = await app.workspaces.trunkCommitUnder(project, stream, judged);
  if (outcome.kind === "passed") {
    await app.workspaces.keepFilesPassedByRemoteChecks(project, stream, judged);
    return { ...outcome, trunkUnder };
  }
  const isCertain = outcome.certain === undefined && isCertainCheck(project, outcome.gate);
  return { ...outcome, ...(isCertain ? { certain: true } : {}), trunkUnder };
}

export function isCertainCheck(
  { checks }: Pick<ProjectConfig, "checks">,
  checkName: string,
): boolean | undefined {
  return checks?.certain.some((name) => isCheckCoveredByCertainName(checkName, name));
}

export function isCheckCoveredByCertainName(checkName: string, certainName: string): boolean {
  return checkName === certainName || checkName.startsWith(`${certainName} `);
}
