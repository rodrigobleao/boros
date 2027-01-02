import type { FakeIssue } from "./fake-github.ts";

export type FakeBlock = { readonly number: number; readonly elsewhere?: string };

export const BLOCKS_OF_ISSUE = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/dependencies\/blocked_by$/;

export function listBlocksAsGitHub(
  repository: string,
  issues: readonly FakeIssue[],
  { blockedBy }: FakeIssue,
): { readonly number: number; readonly state: "open" | "closed" }[] {
  return blockedBy.map(({ number, elsewhere }) => {
    const here = issues.find((each) => elsewhere === undefined && each.number === number);
    const { state = "open", stateReason = null } = here ?? {};
    const repository_url = `https://api.github.com/repos/${elsewhere ?? repository}`;
    return { number, state, state_reason: stateReason, repository_url };
  });
}

export function countBlocksAsGitHub(issues: readonly FakeIssue[], issue: FakeIssue): object {
  const blocks = listBlocksAsGitHub("", issues, issue);
  const blocked_by = blocks.filter(({ state }) => state === "open").length;
  return { blocked_by, blocking: 0, total_blocked_by: blocks.length, total_blocking: 0 };
}
