import { join } from "node:path";
import type { Project, QueueEntryView } from "@boros/shared";
import { type CiVerdict, classify } from "../ci/classify";
import type { CardsBackend, CheckState } from "../core/backend";
import { Git } from "../git";
import type { FailedJob } from "../github/ci-log";
import { bringUpToDate } from "../pipeline/runner/merging";

/** The branch a combined run is pushed to, one per repository, reused by every batch. */
export const QUEUE_BRANCH = "merge-queue";

/** How a batch's combined run on top of the default branch ended. */
export type Combined =
  /** CI ran on the pushed combined commit and passed; `trees`: each card's tree as tested, in batch order. */
  | { state: "success"; trees?: Record<string, string> }
  /** CI ran on it and these checks failed: a real red result, the queue looks for its culprit. */
  | { state: "failure"; checks: string[] }
  /**
   * CI did not give a result (no run appeared, it was cancelled, a runner was lost, it never finished): never a red
   * result, no card is blamed; the queue waits and tries again.
   */
  | { state: "infra"; why: string }
  /** This card's branch does not merge with the cards ahead of it in the batch. */
  | { state: "conflict"; card: string }
  /** CI cannot run on a combined commit here at all (no remote, no way to read a commit's CI): one at a time. */
  | { state: "untestable"; why: string };

/**
 * What CI said about the combined commit, before it is classified. `verdict`: FIX-97's classification of a failed
 * run from GitHub Actions' own records, when the backend can read them.
 */
export type CombinedReading =
  | { state: CheckState; jobs: FailedJob[]; verdict?: CiVerdict }
  /** It was still pending when the queue stopped waiting. */
  | { state: "timeout"; jobs: FailedJob[]; verdict?: CiVerdict };

/**
 * The one place that tells a red combined CI from CI that did not run (FIX-57), on top of FIX-97's classifier: a
 * failure whose jobs never ran (billing, no runner, runner lost) or that a rerun of the same commit passed is not red.
 * Only a code failure of a run that happened is red; never green without a run that passed.
 */
export function classifyCombined(reading: CombinedReading): Combined {
  switch (reading.state) {
    case "success":
      return { state: "success" };
    case "failure": {
      const v = reading.verdict;
      if (v?.kind === "infrastructure") return { state: "infra", why: `CI did not run: ${v.detail}` };
      if (v?.kind === "flaky")
        return { state: "infra", why: `flaky CI on the combined commit (${v.jobs.join(", ")})` };
      const named = [...new Set(reading.jobs.map((j) => j.job))];
      return { state: "failure", checks: named.length > 0 || v?.kind !== "code" ? named : v.failing };
    }
    case "cancelled":
      return { state: "infra", why: "CI on the combined commit was cancelled" };
    case "timeout":
      return { state: "infra", why: "CI on the combined commit did not finish in time" };
    case "pending":
      return { state: "infra", why: "CI on the combined commit had not finished" };
    case "none":
      return { state: "infra", why: "no CI run appeared for the combined commit" };
  }
}

export interface CombinedDeps {
  backend: Pick<CardsBackend, "refChecks" | "refFailedJobs" | "inspectCi">;
  worktreesDir: string;
  /** The branch of a card's run (kv `branch:<project>/<card>`). */
  branchOf: (project: string, card: string) => string | null;
  pollMs?: number;
  timeoutMs?: number;
  /** How long a combined commit may show no check at all before its CI counts as not run (#558: never as green). */
  noneGraceMs?: number;
}

/** Lines a branch changes since it left `base`: insertions plus deletions. */
export async function diffSize(git: Git, base: string): Promise<number> {
  const out = await git.run("diff", "--shortstat", `${base}...HEAD`);
  const n = (re: RegExp) => Number(re.exec(out)?.[1] ?? "0");
  return n(/(\d+) insertion/) + n(/(\d+) deletion/);
}

/**
 * Test cards together: their branches brought in order on top of the default branch, as each will merge (new
 * migrations renumbered after those ahead, ADR 0052, so CI never sees a number twice), pushed to QUEUE_BRANCH, and CI
 * read on the pushed commit. Never touches a card's own branch.
 */
export async function testCombined(
  d: CombinedDeps,
  project: Project,
  cards: QueueEntryView[],
): Promise<Combined> {
  const first = cards[0];
  const repo = project.repos.find((r) => r.name === first?.repo);
  if (!first || !repo || !d.backend.refChecks)
    return { state: "untestable", why: "CI cannot be read on a commit here" };
  const git = new Git(repo.path);
  if (!(await git.tryRun("remote", "get-url", "origin")).ok)
    return { state: "untestable", why: "the repository has no remote to run CI on" };
  await git.tryRun("fetch", "origin");
  const base = `origin/${await git.defaultBranch()}`;
  const dir = join(d.worktreesDir, project.slug, `.merge-queue-${repo.name}`);
  await git.removeWorktree(dir);
  await git.run("worktree", "add", "--detach", dir, base);
  try {
    const wt = new Git(dir);
    let head = await wt.head();
    const trees: Record<string, string> = {};
    for (const c of cards) {
      const branch = d.branchOf(project.slug, c.card);
      if (!branch) return { state: "conflict", card: c.card };
      await wt.run("checkout", "--detach", `origin/${branch}`);
      const up = await bringUpToDate(wt, dir, head, `chore(${c.card}): merge queue`).catch((e: unknown) => ({
        ok: false as const,
        why: e instanceof Error ? e.message : String(e),
      }));
      if (!up.ok) {
        await wt.tryRun("reset", "--hard");
        return { state: "conflict", card: c.card };
      }
      head = await wt.head();
      trees[c.card] = await wt.run("rev-parse", "HEAD^{tree}");
    }
    // The queue's own branch: --force-with-lease against what was just fetched of it.
    await git.tryRun("fetch", "origin", `${QUEUE_BRANCH}:refs/remotes/origin/${QUEUE_BRANCH}`);
    await wt.run("push", "--force-with-lease", "origin", `HEAD:refs/heads/${QUEUE_BRANCH}`);
    // CI is read on the commit just pushed, never on the branch name: an older run of the branch never counts.
    const state = await waitForCombined(d, project, repo.name, head);
    const jobs =
      state === "failure" && d.backend.refFailedJobs
        ? await d.backend.refFailedJobs(project, repo.name, head).catch(() => [])
        : [];
    // FIX-97's classifier on the run's own records; unreadable records leave the failure as it reads.
    const inspection =
      state === "failure" && d.backend.inspectCi
        ? await d.backend.inspectCi(repo, head).catch(() => null)
        : null;
    const verdict = inspection ? classify(inspection) : undefined;
    const result = classifyCombined({ state, jobs, ...(verdict ? { verdict } : {}) });
    return result.state === "success" ? { ...result, trees } : result;
  } finally {
    await git.removeWorktree(dir);
  }
}

/**
 * CI on the combined commit once it finished. "none" right after a push means "not registered yet" (#558): it is
 * believed only after the grace period, and then means CI did not run, never that it passed.
 */
async function waitForCombined(
  d: CombinedDeps,
  project: Project,
  repo: string,
  sha: string,
): Promise<CheckState | "timeout"> {
  const read = d.backend.refChecks;
  if (!read) return "none";
  const start = Date.now();
  const poll = d.pollMs ?? 20_000;
  for (;;) {
    const state = await read.call(d.backend, project, repo, sha);
    const elapsed = Date.now() - start;
    if (state === "success" || state === "failure" || state === "cancelled") return state;
    if (state === "none" && elapsed >= (d.noneGraceMs ?? 2 * 60_000)) return "none";
    if (elapsed >= (d.timeoutMs ?? 60 * 60_000)) return "timeout";
    await new Promise((r) => setTimeout(r, poll));
  }
}
