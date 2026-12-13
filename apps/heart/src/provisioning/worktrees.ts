/**
 * The folder name of a card's worktree. An issue-reference id (`boros#1148`) has a '#' that Vite's cleanUrl and
 * Node's file:// URLs cut at, which breaks Vitest in the worktree, so the folder is named without it (`boros-1148`).
 * Other ids (`FIX-12`) are unchanged.
 */
export function worktreeFolder(cardId: string): string {
  return cardId.replaceAll("#", "-");
}

/** The card id a worktree folder may stand for, when it was named by `worktreeFolder` from an issue reference. */
export function cardIdOfFolder(folder: string): string {
  return folder.replace(/^(.*)-(\d+)$/, "$1#$2");
}

/** Running-card key `<project>/<card id>` as the folder path segment pair `<project>/<folder>`. */
export function worktreeKey(key: string): string {
  const slash = key.indexOf("/");
  return slash < 0 ? worktreeFolder(key) : `${key.slice(0, slash)}/${worktreeFolder(key.slice(slash + 1))}`;
}
