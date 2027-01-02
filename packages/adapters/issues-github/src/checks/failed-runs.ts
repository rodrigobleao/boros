import type { Reach } from "../shared/rest.ts";
import type { Run } from "./check-runs.ts";
import type { UnansweredLog, UnreadableLog } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import { type RunWithLog, whereOf } from "./refusal-words.ts";

type RunWithUnreadableLog = { readonly run: Run; readonly log: UnreadableLog };
type RunWithUnansweredLog = { readonly run: Run; readonly log: UnansweredLog };

export type RunsThatRefusedNothing = {
  readonly blind: readonly Run[];
  readonly unread: readonly RunWithUnreadableLog[];
  readonly unanswered: readonly RunWithUnansweredLog[];
};

type FailedRunsByLog = RunsThatRefusedNothing & { readonly refusing: readonly RunWithLog[] };

export async function sortFailedRunsByLog(
  reach: Reach,
  repository: string,
  failed: readonly Run[],
): Promise<FailedRunsByLog> {
  const refusing: RunWithLog[] = [];
  const blind: Run[] = [];
  const unread: RunWithUnreadableLog[] = [];
  const unanswered: RunWithUnansweredLog[] = [];
  for (const run of failed) {
    const log = await fetchLogOfActionsJob(reach, repository, run.id);
    if (log.kind === "unreadable") unread.push({ run, log });
    else if (log.kind === "unanswered") unanswered.push({ run, log });
    else if (log.kind === "read" && log.couldTellNothing) blind.push(run);
    else refusing.push({ run, log });
  }
  return { refusing, blind, unread, unanswered };
}

export function listRunsWithoutLog({ unread, unanswered }: RunsThatRefusedNothing): Run[] {
  return [...unread, ...unanswered].map(({ run }) => run);
}

export function tellFirstRunThatRefusedNothing({
  blind,
  unread,
}: RunsThatRefusedNothing): string | undefined {
  const [unsure] = blind;
  if (unsure)
    return `the check ${unsure.name} ran and could tell nothing about the change.${whereOf(unsure)}`;
  const [lost] = unread;
  if (!lost) return undefined;
  const { run, log } = lost;
  return `the check ${run.name} ended as ${run.conclusion}, and its log could not be read: ${log.why}.${whereOf(run)}`;
}
