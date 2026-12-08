import type { Git } from "../git";

/**
 * Where a card's run starts. A branch that exists on the remote holds the card's pull request (deleting it closes
 * the pull request): every run continues on it, whatever brought the card back to Ready (a restart of boros, a
 * recovery, a retry, a move by hand). Only an explicit restart from scratch starts over, on a new branch.
 */
export type CardStart =
  /** Continue on `ref`, the card's earlier work; `remote` is the remote branch's commit, null when it has none. */
  { kind: "resume"; ref: string; remote: string | null } | { kind: "fresh" };

/**
 * The ref holding a card's earlier work, or null when its branch no longer exists. The remote branch (the one of the
 * pull request) wins, unless the local one only adds commits to it.
 */
export async function findCardBranch(
  git: Git,
  branch: string,
): Promise<{ ref: string | null; remote: string | null }> {
  const resolve = async (ref: string) => {
    const r = await git.tryRun("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return r.ok ? r.out : null;
  };
  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;
  const local = await resolve(localRef);
  const remote = await resolve(remoteRef);
  if (!remote) return { ref: local ? localRef : null, remote: null };
  const ahead = local && (await git.tryRun("merge-base", "--is-ancestor", remoteRef, localRef)).ok;
  return { ref: ahead ? localRef : remoteRef, remote };
}

/**
 * Decide where a card's run starts, from the refs last fetched. `retry`: a blocked card retried, which also keeps a
 * branch that was never pushed. `fresh`: the user restarted the card from scratch on this (new) branch.
 */
export async function cardStart(
  git: Git,
  branch: string,
  { retry, fresh }: { retry: boolean; fresh: boolean },
): Promise<CardStart> {
  if (fresh) return { kind: "fresh" };
  const { ref, remote } = await findCardBranch(git, branch);
  if (ref && (remote !== null || retry)) return { kind: "resume", ref, remote };
  return { kind: "fresh" };
}

/**
 * A branch name for a card restarted from scratch: `name` itself when no branch has it, locally or on the remote,
 * otherwise `name-2`, `name-3`… The old branch is kept, with its closed pull request.
 */
export async function unusedBranch(git: Git, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    if ((await findCardBranch(git, candidate)).ref === null) return candidate;
  }
}
