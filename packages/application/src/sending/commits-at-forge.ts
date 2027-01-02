import { type CommitId, findChecksAwaitedBy, type Instant, MS_PER_MINUTE } from "@boros/kernel";
import { type Cursor, START_OF_LOG } from "../log/cursor.ts";
import { logOf } from "../log/log.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { findSentRound, isEffectOfProject } from "./line-of-rounds.ts";
import { nameRoundInLine } from "./name-of-round.ts";

export type CommitAtForge = { readonly project: ProjectConfig; readonly commit: CommitId };

export type ProjectWithChecks = ProjectConfig & {
  readonly checks: NonNullable<ProjectConfig["checks"]>;
};

export function isProjectWithChecks(project: ProjectConfig): project is ProjectWithChecks {
  return project.checks !== undefined;
}

export function nameCommitAtForge({ project, commit }: CommitAtForge): string {
  return JSON.stringify([project.id, commit]);
}

async function findCommitAwaitedByEffect(
  { ids }: Pick<Application, "ids">,
  tx: Pick<WorkTransaction, "eventsOf" | "checksOnTrunkOf">,
  pending: PendingEffect,
): Promise<CommitId | undefined> {
  const { id, stream, origin, effect } = pending;
  if (effect.kind !== "AwaitChecks") return undefined;
  const checks = await tx.checksOnTrunkOf(origin);
  if (checks.some(({ waiting }) => waiting.includes(id))) return undefined;
  const { history, state } = await logOf(tx, stream);
  if (findChecksAwaitedBy(state)?.ask !== effect.ask) return undefined;
  return findSentRound(history, nameRoundInLine({ ids }, pending, checks))?.commit;
}

export async function listCommitsOfAwaitedRounds(
  app: Pick<Application, "ids">,
  tx: Pick<WorkTransaction, "pendingEffects" | "eventsOf" | "checksOnTrunkOf">,
  projects: readonly ProjectWithChecks[],
): Promise<readonly CommitAtForge[]> {
  const awaited: CommitAtForge[] = [];
  for (const pending of await tx.pendingEffects()) {
    const project = projects.find((each) => isEffectOfProject(pending, originOfProject(each)));
    if (project === undefined) continue;
    const commit = await findCommitAwaitedByEffect(app, tx, pending);
    if (commit !== undefined) awaited.push({ project, commit });
  }
  return awaited;
}

type SendingInLog = { readonly commit: CommitId; readonly sentAt: Instant };

type LogReadSoFar = { readonly readUpTo: Cursor; readonly sendings: readonly SendingInLog[] };

export class CommitsSentInLogs {
  private readonly logOfEachProject = new Map<string, LogReadSoFar>();

  async listCommitsStillInTime(
    { store, clock }: Pick<Application, "store" | "clock">,
    project: ProjectWithChecks,
  ): Promise<readonly CommitId[]> {
    const before = this.findLogReadOf(project);
    const { readUpTo, recorded } = await store.transaction(async (tx) => {
      const end = await tx.lastCursor();
      return {
        readUpTo: end,
        recorded: await tx.eventsAfter(originOfProject(project), before.readUpTo, end),
      };
    });
    const sentSince = recorded.flatMap(({ event: { meta, body } }) =>
      body.type === "ChecksSent" ? [{ commit: body.commit, sentAt: meta.occurredAt }] : [],
    );
    const { startTimeoutMinutes, timeoutMinutes } = project.checks;
    const timeToEndMs = (startTimeoutMinutes + timeoutMinutes) * MS_PER_MINUTE;
    const now = clock.now();
    const sendings = [...before.sendings, ...sentSince].filter(({ sentAt }) => now - sentAt < timeToEndMs);
    this.logOfEachProject.set(project.id, { readUpTo, sendings });
    return [...new Set(sendings.map(({ commit }) => commit))];
  }

  forgetCommitThatEnded(project: ProjectWithChecks, commit: CommitId): void {
    const { readUpTo, sendings } = this.findLogReadOf(project);
    this.logOfEachProject.set(project.id, {
      readUpTo,
      sendings: sendings.filter((sending) => sending.commit !== commit),
    });
  }

  private findLogReadOf({ id }: ProjectWithChecks): LogReadSoFar {
    return this.logOfEachProject.get(id) ?? { readUpTo: START_OF_LOG, sendings: [] };
  }
}
