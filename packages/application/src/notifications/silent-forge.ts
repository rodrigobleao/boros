import { type Instant, type ProjectId, tellSilentForgeAt } from "@boros/kernel";
import type { ForgeSilence, HearAnsweredLook } from "../gates/remote-checks.ts";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, PendingEffect } from "../ports.ts";
import { oneLine, writeInstantAsDate } from "../shared/text.ts";

export const TROUBLE_SUBJECT_OF_A_SILENT_FORGE = "the answers of the forge about the checks of the project ";

type TellsOfSilentForges = Pick<Application, "clock" | "policy" | "projects" | "troubles">;

function listSilences(pending: readonly PendingEffect[]): ForgeSilence[] {
  return pending.flatMap(({ forgeSilence }) => forgeSilence ?? []);
}

function describeSilentForge(project: ProjectId, { since, firstFailure }: ForgeSilence): string {
  return oneLine(`
    The forge has given no answer about the checks of the project ${project} since ${writeInstantAsDate(since)}.
    The streams that wait for it keep their place, and boros goes on asking by itself.
    The first call that failed: ${firstFailure}
  `);
}

function tellSilenceOfProject(
  { clock, policy, troubles }: Omit<TellsOfSilentForges, "projects">,
  project: ProjectId,
  pending: readonly PendingEffect[],
): void {
  const silences = listSilences(pending.filter(({ origin }) => origin.project === project));
  const [oldest] = silences.toSorted((one, other) => one.since - other.since);
  const isTold = oldest !== undefined && clock.now() >= tellSilentForgeAt(oldest.since, policy);
  const subject = subjectThatMayWorkAgain(`${TROUBLE_SUBJECT_OF_A_SILENT_FORGE}${project}`);
  troubles.tell(subject, isTold ? [describeSilentForge(project, oldest)] : []);
}

export function tellSilentForges(app: TellsOfSilentForges, pending: readonly PendingEffect[]): void {
  for (const { id } of app.projects.all()) tellSilenceOfProject(app, id, pending);
}

export function listInstantsToTellSilences(
  { policy }: Pick<Application, "policy">,
  pending: readonly PendingEffect[],
): Instant[] {
  return listSilences(pending).map(({ since }) => tellSilentForgeAt(since, policy));
}

function endSilenceOfEffect(app: Application, { id, origin }: PendingEffect): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) return;
    await tx.recordForgeSilence(id);
    tellSilenceOfProject(app, origin.project, await tx.pendingEffects());
  });
}

export function endSilenceOnceForgeAnswers(app: Application, pending: PendingEffect): Application {
  const { checks } = app;
  let isSilenceKept = pending.forgeSilence !== undefined;
  const hearAnsweredLook: HearAnsweredLook = async () => {
    if (!isSilenceKept) return;
    await endSilenceOfEffect(app, pending);
    isSilenceKept = false;
  };
  return {
    ...app,
    checks: {
      judge: (project, commit, isGivenUp, _hearAnsweredLook, findStuckJobs) =>
        checks.judge(project, commit, isGivenUp, hearAnsweredLook, findStuckJobs),
      judgeTrunk: (project, commit, isGivenUp) =>
        checks.judgeTrunk(project, commit, isGivenUp, hearAnsweredLook),
      readJobsOfCommit: (project, commit) => checks.readJobsOfCommit(project, commit),
      listScheduledChecks: (project, asked) => checks.listScheduledChecks(project, asked),
    },
  };
}
