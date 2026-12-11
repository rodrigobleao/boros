import type { GitHub } from "../github/github";

export type CheckState = "success" | "pending" | "failure" | "cancelled" | "none";

/**
 * What a release needs from the repository's host, as one boundary: GitHub in production, a fake in tests.
 * Repositories are `owner/name`.
 */
export interface ReleaseHost {
  /** CI on a ref (a commit or a branch). */
  checks(repo: string, ref: string): Promise<CheckState>;
  openPullRequest(
    repo: string,
    head: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }>;
  pullRequestState(repo: string, number: number): Promise<"open" | "closed" | "merged">;
  closePullRequest(repo: string, number: number, comment: string): Promise<void>;
  /** Squash-merge a pull request. */
  merge(repo: string, number: number, title: string): Promise<void>;
  /** The commit a merged pull request left on its base branch. */
  mergeCommit(repo: string, number: number): Promise<string>;
  /** The commit a tag points to, or null when there is no such tag. */
  tagCommit(repo: string, tag: string): Promise<string | null>;
  createTag(repo: string, tag: string, sha: string): Promise<void>;
  hasRelease(repo: string, tag: string): Promise<boolean>;
  /**
   * Publish a GitHub release. A stable one (MAJOR.STABLE.0, HEART-110) is marked as the latest release; a daily one is
   * a pre-release.
   */
  createRelease(repo: string, tag: string, notes: string, kind?: { stable: boolean }): Promise<void>;
  /** Undo a promotion: delete a tag's GitHub release, then the tag. Absent: promotions cannot be undone. */
  deleteRelease?(repo: string, tag: string): Promise<void>;
  deleteTag?(repo: string, tag: string): Promise<void>;
}

/** The release host over the GitHub API. */
export function githubReleaseHost(github: () => Promise<GitHub>): ReleaseHost {
  return {
    checks: async (repo, ref) => (await github()).checks(repo, ref),
    openPullRequest: async (repo, head, base, title, body) =>
      (await github()).openPullRequest(repo, head, base, title, body),
    pullRequestState: async (repo, number) => (await github()).pullRequestState(repo, number),
    closePullRequest: async (repo, number, comment) =>
      (await github()).closePullRequest(repo, number, comment),
    merge: async (repo, number, title) => (await github()).squashMerge(repo, number, title),
    mergeCommit: async (repo, number) => (await github()).mergeCommit(repo, number),
    tagCommit: async (repo, tag) => (await github()).tagCommit(repo, tag),
    createTag: async (repo, tag, sha) => (await github()).createTag(repo, tag, sha),
    hasRelease: async (repo, tag) => (await github()).hasRelease(repo, tag),
    createRelease: async (repo, tag, notes, kind) =>
      (await github()).createRelease(repo, tag, notes, { stable: kind?.stable ?? false }),
    deleteRelease: async (repo, tag) => (await github()).deleteRelease(repo, tag),
    deleteTag: async (repo, tag) => (await github()).deleteTag(repo, tag),
  };
}
