import {
  type Card,
  closesLine,
  fileSafeCardRef,
  isLegacyCardId,
  issueNumberOf,
  issueRepoOf,
  type Project,
} from "@boros/shared";

/**
 * A card's pull request title and squash commit subject (ADR 0035): Conventional Commits, without a card id. The
 * issue is linked from the body instead (closesIssue).
 */
export function pullRequestTitle(card: Pick<Card, "type" | "title">, title = card.title): string {
  return `${card.type}: ${title}`;
}

/**
 * The line of a pull request's body that links and closes the card's issue: `Closes #12`, or
 * `Closes owner/repo#12` when the issue is in another repository than the pull request.
 */
export function closesIssue(project: Project, card: Pick<Card, "id" | "repo" | "issue">): string {
  const number = card.issue?.number ?? issueNumberOf(card.id);
  if (number === null) return "Closes #?";
  const pr = project.repos.find((r) => r.name === card.repo)?.github ?? "";
  const issue = project.repos.find((r) => r.name === (issueRepoOf(card.id) ?? card.repo))?.github ?? pr;
  return closesLine(issue, pr, number);
}

/**
 * `git log --grep` patterns (extended regular expressions) that find a card's squash merge on the default branch:
 * its `Closes #12` line, and for a card with an old id the `(<ID>):` its commit subject held before ADR 0035.
 */
export function mergeGreps(card: Pick<Card, "id" | "alias">): string[] {
  const greps: string[] = [];
  const number = issueNumberOf(card.id);
  if (number !== null) greps.push(`^Closes ([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#${number}$`);
  const old = card.alias ?? (isLegacyCardId(card.id) ? card.id : undefined);
  if (old) greps.push(`\\(${old}\\):`);
  return greps;
}

/**
 * The folder a card's worktree lives in under `<worktrees>/<project>/`: a filesystem-safe form of its id. A card
 * made before ADR 0035 keeps the folder of its old id while that folder exists (its run may hold work there).
 */
export function worktreeName(card: Pick<Card, "id" | "alias">, exists: (name: string) => boolean): string {
  if (card.alias && exists(card.alias)) return card.alias;
  return fileSafeCardRef(card.id);
}
