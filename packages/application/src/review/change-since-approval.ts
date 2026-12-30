import type { CommitId } from "@boros/kernel";
import { changedNothing } from "../log/history.ts";
import { findLastApproval } from "../log/last-approval.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type ChangeSinceApproval, MAX_DIFFERENCE_SHOWN_CHARS } from "./change-since-approval-told.ts";

export async function readChangeSinceApproval(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  history: readonly StoredEvent[],
  present: CommitId,
): Promise<ChangeSinceApproval | undefined> {
  const approval = changedNothing(history) ? undefined : findLastApproval(history);
  if (approval === undefined) return undefined;
  const { commit: approved, hasClashedSince } = approval;
  const maxChars = MAX_DIFFERENCE_SHOWN_CHARS;
  const comparison = await workspaces.compareWithApprovedChange(project, { approved, present, maxChars });
  return comparison === undefined ? undefined : { approved, comparison, hasClashedSince };
}
