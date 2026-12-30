import type { CommitId } from "@boros/kernel";
import { findCommitApprovedBeforeClash } from "../log/approval-before-clash.ts";
import { changedNothing } from "../log/history.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { MAX_DIFFERENCE_SHOWN_CHARS, type SettledClash } from "./settled-clash-told.ts";

export async function readClashSettledSinceApproval(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  history: readonly StoredEvent[],
  present: CommitId,
): Promise<SettledClash | undefined> {
  const approved = changedNothing(history) ? undefined : findCommitApprovedBeforeClash(history);
  if (approved === undefined) return undefined;
  const maxChars = MAX_DIFFERENCE_SHOWN_CHARS;
  const comparison = await workspaces.compareWithApprovedChange(project, { approved, present, maxChars });
  return comparison === undefined ? undefined : { approved, comparison };
}
