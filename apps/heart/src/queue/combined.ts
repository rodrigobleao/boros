import { join } from "node:path";
import type { Project, QueueEntryView } from "@boros/shared";
import type { CardsBackend, CheckState } from "../core/backend";
import { Git } from "../git";

/** The branch a combined run is pushed to, one per repository, reused by every batch. */
export const QUEUE_BRANCH = "merge-queue";

/** How a batch's combined run on top of the default branch ended. */
export type Combined =
  | { state: "success" }
  | { state: "failure"; checks: string[] }
  /** No CI ran on the combined branch (none configured for it, or none could run): the cards go one at a time. */
  | { state: "none" }
  /** This card's branch does not merge with the cards ahead of it in the batch. */
  | { state: "conflict"; card: string };

export interface CombinedDeps {
  backend: Pick<CardsBackend, "refChecks" | "refFailedJobs">;
  worktreesDir: string;
  /** The branch of a card's run (kv `branch:<project>/<card>`). */
  branchOf: (project: string, card: string) => string | null;
  pollMs?: number;
  timeoutMs?: number;
  /** How long a combined run may show no check at all before the batch counts as having no CI. */
  noneGraceMs?: number;
}

/** Lines a branch changes since it left `base`: insertions plus deletions. */
export async function diffSize(git: Git, base: string): Promise<number> {
  const out = await git.run("diff", "--shortstat", `${base}...HEAD`);
  const n = (re: RegExp) => Number(re.exec(out)?.[1] ?? "0");
  return n(/(\d+) insertion/) + n(/(\d+) deletion/);
}

/**
 * Test cards together: their branches merged in order on top of the default branch, pushed to QUEUE_BRANCH, and CI
 * read on it. Never touches a card's own branch.
 */
export async function testCombined(
  d: CombinedDeps,
  project: Project,
  cards: QueueEntryView[],
): Promise<Combined> {
  const first = cards[0];
  const repo = project.repos.find((r) => r.name === first?.repo);
  if (!first || !repo || !d.backend.refChecks) return { state: "none" };
  const git = new Git(repo.path);
  if (!(await git.tryRun("remote", "get-url", "origin")).ok) return { state: "none" };
  await git.tryRun("fetch", "origin");
  const base = `origin/${await git.defaultBranch()}`;
  const dir = join(d.worktreesDir, project.slug, `.${QUEUE_BRANCH}-${repo.name}`);
  await git.removeWorktree(dir);
  await git.run("worktree", "add", "--detach", dir, base);
  try {
    const wt = new Git(dir);
    for (const c of cards) {
      const branch = d.branchOf(project.slug, c.card);
      if (!branch) return { state: "conflict", card: c.card };
      const merged = await wt.tryRun(
        "-c",
        "user.name=boros",
        "-c",
        "user.email=boros@localhost",
        "merge",
        "--no-ff",
        "--no-edit",
        "-m",
        `merge queue: ${c.card}`,
        `origin/${branch}`,
      );
      if (!merged.ok) {
        await wt.tryRun("merge", "--abort");
        return { state: "conflict", card: c.card };
      }
    }
    // The queue's own branch: --force-with-lease against what was just fetched of it.
    await git.tryRun("fetch", "origin", `${QUEUE_BRANCH}:refs/remotes/origin/${QUEUE_BRANCH}`);
    await wt.run("push", "--force-with-lease", "origin", `HEAD:refs/heads/${QUEUE_BRANCH}`);
    const sha = await wt.head();
    const state = await waitForCombined(d, project, repo.name, sha);
    if (state === "success") return { state: "success" };
    if (state === "failure") {
      const jobs = d.backend.refFailedJobs
        ? await d.backend.refFailedJobs(project, repo.name, sha).catch(() => [])
        : [];
      return { state: "failure", checks: [...new Set(jobs.map((j) => j.job))] };
    }
    return { state: "none" };
  } finally {
    await git.removeWorktree(dir);
  }
}

/** CI on the combined commit once it finished; `none` when no check showed up within the grace period. */
async function waitForCombined(
  d: CombinedDeps,
  project: Project,
  repo: string,
  sha: string,
): Promise<CheckState> {
  const read = d.backend.refChecks;
  if (!read) return "none";
  const start = Date.now();
  const poll = d.pollMs ?? 20_000;
  for (;;) {
    const state = await read.call(d.backend, project, repo, sha);
    const elapsed = Date.now() - start;
    if (state === "success" || state === "failure" || state === "cancelled") return state;
    if (state === "none" && elapsed >= (d.noneGraceMs ?? 2 * 60_000)) return "none";
    if (elapsed >= (d.timeoutMs ?? 60 * 60_000)) return "failure";
    await new Promise((r) => setTimeout(r, poll));
  }
}
