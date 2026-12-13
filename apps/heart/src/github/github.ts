import { randomUUID } from "node:crypto";
import { execa } from "execa";
import { type Octokit, RequestError } from "octokit";
import type { FailedJob } from "./ci-log";
import { type ClientClock, type ClientLimits, GitHubClient, UNTHROTTLED } from "./client";
import { OctokitIssues } from "./octokit-issues";
import { newOutboxEntry, type OutboxStore, outboxMarker } from "./outbox";
import type { GitHubIssues } from "./port";

/** How a GitHub is built: its client's limits and clock, and the write outbox of comments. */
export interface GitHubOptions {
  limits?: () => ClientLimits;
  clock?: ClientClock;
  /** Without one, comments are sent directly (the CLI, tests). */
  outbox?: OutboxStore;
}

/** What a replay of the outbox did. */
export interface OutboxReplay {
  /** Comments GitHub never got, sent now. */
  sent: number;
  /** Comments GitHub already had: not sent again. */
  found: number;
  /** Entries whose issue no longer exists. */
  dropped: number;
  /** Entries that could not be replayed this time (kept for the next start), with why. */
  failed: string[];
}

/** One review of a pull request: its body and the comments anchored to lines of the change (HEART-103). */
export interface PullRequestReview {
  body: string;
  comments: Array<{ path: string; line: number; body: string }>;
  /** The commit the lines belong to; GitHub takes the pull request's latest without it. */
  commit?: string;
}

/** Clock slack when looking for a replayed comment: GitHub's clock may run behind this machine's. */
const REPLAY_SLACK_MS = 10 * 60_000;

/**
 * This process, for the outbox: shared by every GitHub it builds, so a replay never takes a comment another client of
 * the same process is still sending for one left by an earlier process.
 */
const PROCESS_BOOT = randomUUID();

/**
 * A factory that builds its GitHub once, however many callers ask at the same time: concurrent first calls share one
 * build (one queue, one outbox replay). A failed build is tried again at the next call.
 */
export function sharedGitHub(build: () => Promise<GitHub>): () => Promise<GitHub> {
  let pending: Promise<GitHub> | null = null;
  return () => {
    pending ??= build().catch((e: unknown) => {
      pending = null;
      throw e;
    });
    return pending;
  };
}

/** How long a merge GitHub is already doing may take to land: checks of the pull request, and the gap between them. */
const MERGE_CHECKS = 30;
const MERGE_CHECK_MS = 2_000;

const MAX_FAILED_JOBS = 5;

/** A downloaded log: text, or bytes when the server did not call it text. */
function logText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  throw new Error("GitHub returned no log text");
}

/** Conclusions of a check or run that did not pass. */
const UNSUCCESSFUL = new Set(["failure", "cancelled", "timed_out", "startup_failure"]);

/** GitHub's refusal of a rerun of a run, or a job of a run, that is still going ("… is already running"). */
const ALREADY_RUNNING = /already running/i;

/**
 * Ask GitHub to run `target` again. One that is already running counts as requested (FIX-220): its checks report the
 * result all the same.
 */
async function requestRerun(target: string, request: () => Promise<unknown>): Promise<void> {
  try {
    await request();
  } catch (e) {
    if (e instanceof RequestError && e.status === 403 && ALREADY_RUNNING.test(e.message)) return;
    throw new Error(`could not rerun ${target}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/**
 * Every GitHub operation goes through the heart, never through an agent: agents hold no GitHub credentials
 * (decision 35). The token is the one the GitHub CLI already has (`gh auth token`).
 */
export class GitHub {
  /** Card storage: issues, labels, milestones, dependencies and the project boards (ADR 0037). */
  readonly issues: GitHubIssues;

  /** The client's Octokit: every request it makes goes through the client's queue (ADR 0067). */
  readonly octokit: Octokit;
  /** This process: the outbox replays only what earlier processes left. */
  private readonly boot = PROCESS_BOOT;
  private readonly outbox: OutboxStore | null;

  private constructor(
    readonly client: GitHubClient,
    options: GitHubOptions,
  ) {
    this.octokit = client.octokit;
    this.issues = new OctokitIssues(client.octokit);
    this.outbox = options.outbox ?? null;
  }

  static async fromGhCli(options: GitHubOptions = {}): Promise<GitHub> {
    const { stdout } = await execa("gh", ["auth", "token"]);
    const client = new GitHubClient({ token: stdout.trim(), limits: options.limits, clock: options.clock });
    return new GitHub(client, options);
  }

  /** `fetch` replaces the network (tests); without `limits`, writes are not spaced. */
  static withToken(token: string, fetch?: typeof globalThis.fetch, options: GitHubOptions = {}): GitHub {
    const limits = options.limits ?? (() => UNTHROTTLED);
    return new GitHub(new GitHubClient({ token, fetch, limits, clock: options.clock }), options);
  }

  private split(fullName: string): { owner: string; repo: string } {
    const [owner, repo] = fullName.split("/");
    if (!owner || !repo) throw new Error(`invalid repo: ${fullName}`);
    return { owner, repo };
  }

  async viewer(): Promise<string> {
    const { data } = await this.octokit.rest.users.getAuthenticated();
    return data.login;
  }

  async createPrivateRepo(name: string, description: string): Promise<string> {
    const { data } = await this.octokit.rest.repos.createForAuthenticatedUser({
      name,
      description,
      private: true,
      auto_init: true,
    });
    return data.full_name;
  }

  /** Where git clones a repository from. A method so that a test double can serve local repositories. */
  cloneUrl(fullName: string): string {
    return `https://github.com/${fullName}.git`;
  }

  /**
   * Comment on an issue or pull request. With an outbox, the comment is recorded first and carries its marker, so a
   * heart killed while sending it sends it at the next start (replayOutbox), and never twice. A comment that fails
   * while the heart runs is not kept: the error reaches the caller, which decides.
   */
  async comment(fullName: string, issueNumber: number, body: string): Promise<void> {
    if (!this.outbox) return this.postComment(fullName, issueNumber, body);
    const entry = newOutboxEntry(fullName, issueNumber, body, this.boot, new Date(this.client.queue.now()));
    this.outbox.add(entry);
    try {
      await this.postComment(fullName, issueNumber, `${body}\n\n${outboxMarker(entry.id)}`);
    } finally {
      this.outbox.remove(entry.id);
    }
  }

  private async postComment(fullName: string, issueNumber: number, body: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
  }

  /**
   * Send the comments earlier processes recorded and did not see GitHub take (a heart killed mid-send). A comment
   * GitHub already has (its marker is on the issue) is only forgotten.
   */
  async replayOutbox(): Promise<OutboxReplay> {
    const done: OutboxReplay = { sent: 0, found: 0, dropped: 0, failed: [] };
    if (!this.outbox) return done;
    for (const entry of this.outbox.leftBy(this.boot)) {
      const { owner, repo } = this.split(entry.repo);
      const marker = outboxMarker(entry.id);
      try {
        const since = new Date(Date.parse(entry.createdAt) - REPLAY_SLACK_MS).toISOString();
        const comments = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
          owner,
          repo,
          issue_number: entry.number,
          since,
          per_page: 100,
        });
        if (comments.some((c) => c.body?.includes(marker))) done.found++;
        else {
          await this.postComment(entry.repo, entry.number, `${entry.body}\n\n${marker}`);
          done.sent++;
        }
        this.outbox.remove(entry.id);
      } catch (e) {
        if (e instanceof RequestError && (e.status === 404 || e.status === 410)) {
          this.outbox.remove(entry.id);
          done.dropped++;
        } else
          done.failed.push(`${entry.repo}#${entry.number}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return done;
  }

  async openPullRequest(
    fullName: string,
    head: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.pulls.create({ owner, repo, head, base, title, body });
    return { number: data.number, url: data.html_url };
  }

  /**
   * Post one review on a pull request, its line comments batched with it. It is a comment review: GitHub lets nobody
   * approve or request changes on their own pull request. GitHub refuses the whole review (422) when a line is not
   * part of the pull request's diff or the commit was not pushed: the comments then go into the body, so no finding
   * is lost.
   */
  async reviewPullRequest(fullName: string, number: number, review: PullRequestReview): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const target = { owner, repo, pull_number: number, event: "COMMENT" as const };
    try {
      await this.octokit.rest.pulls.createReview({
        ...target,
        body: review.body,
        ...(review.commit ? { commit_id: review.commit } : {}),
        comments: review.comments.map((c) => ({ ...c, side: "RIGHT" })),
      });
    } catch (e) {
      if (!(e instanceof RequestError && e.status === 422) || review.comments.length === 0) throw e;
      const moved = review.comments.map((c) => `**${c.path}:${c.line}**\n\n${c.body}`).join("\n\n");
      await this.octokit.rest.pulls.createReview({ ...target, body: `${review.body}\n\n${moved}` });
    }
  }

  async pullRequestState(fullName: string, number: number): Promise<"open" | "closed" | "merged"> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.pulls.get({ owner, repo, pull_number: number });
    if (data.merged) return "merged";
    return data.state === "open" ? "open" : "closed";
  }

  /** False when GitHub refuses (422): the head branch was deleted, recreated or force-pushed since it closed. */
  async reopenPullRequest(fullName: string, number: number): Promise<boolean> {
    const { owner, repo } = this.split(fullName);
    try {
      await this.octokit.rest.pulls.update({ owner, repo, pull_number: number, state: "open" });
      return true;
    } catch (e) {
      if (e instanceof RequestError && e.status === 422) return false;
      throw e;
    }
  }

  /** Close every open pull request whose head branch matches, with a comment first. Returns their numbers. */
  async closePullRequests(
    fullName: string,
    matches: (branch: string) => boolean,
    comment: string,
  ): Promise<number[]> {
    const { owner, repo } = this.split(fullName);
    const open = await this.octokit.paginate(this.octokit.rest.pulls.list, {
      owner,
      repo,
      state: "open",
      per_page: 100,
    });
    const mine = open.filter((pr) => matches(pr.head.ref));
    for (const pr of mine) {
      await this.comment(fullName, pr.number, comment);
      await this.octokit.rest.pulls.update({ owner, repo, pull_number: pr.number, state: "closed" });
    }
    return mine.map((pr) => pr.number);
  }

  /** Combined CI state of a PR head: success | pending | failure | none. */
  /** CI on a ref: `cancelled` when a check was cancelled and none failed (often no runner picked it up). */
  async checks(
    fullName: string,
    ref: string,
  ): Promise<"success" | "pending" | "failure" | "cancelled" | "none"> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref });
    if (data.total_count === 0) return "none";
    if (data.check_runs.some((r) => r.conclusion === "failure" || r.conclusion === "timed_out"))
      return "failure";
    if (data.check_runs.some((r) => r.conclusion === "cancelled")) return "cancelled";
    if (data.check_runs.some((r) => r.status !== "completed")) return "pending";
    return "success";
  }

  /** Each job (check run) on a ref's commit: the latest run of each, with its commit and conclusion. */
  async checkRuns(
    fullName: string,
    ref: string,
  ): Promise<
    Array<{
      id: number;
      name: string;
      sha: string;
      conclusion: string | null;
      startedAt: string | null;
      completedAt: string | null;
    }>
  > {
    const { owner, repo } = this.split(fullName);
    const runs = await this.octokit.paginate(this.octokit.rest.checks.listForRef, {
      owner,
      repo,
      ref,
      filter: "latest",
      per_page: 100,
    });
    return runs.map((r) => ({
      id: Number(r.id),
      name: r.name,
      sha: r.head_sha,
      conclusion: r.conclusion,
      startedAt: r.started_at ?? null,
      completedAt: r.completed_at ?? null,
    }));
  }

  /**
   * The log of a GitHub Actions job (a check run's id is its job's id). "" when there is none: a check run that is
   * not an Actions job, or a log that expired.
   */
  async jobLog(fullName: string, jobId: number): Promise<string> {
    const { owner, repo } = this.split(fullName);
    try {
      const { data } = await this.octokit.rest.actions.downloadJobLogsForWorkflowRun({
        owner,
        repo,
        job_id: jobId,
      });
      return typeof data === "string" ? data : "";
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (status === 404 || status === 410) return "";
      throw new Error(`could not read the log of job ${jobId} in ${fullName}: ${String(e)}`);
    }
  }

  /** Run one GitHub Actions job again on the same commit (with the jobs that depend on it). */
  async rerunJob(fullName: string, jobId: number): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await requestRerun(`job ${jobId} in ${fullName}`, () =>
      this.octokit.rest.actions.reRunJobForWorkflowRun({ owner, repo, job_id: jobId }),
    );
  }

  /** The failed checks of a ref, with the log of each GitHub Actions job: why a log is missing, otherwise. */
  async failedJobs(fullName: string, ref: string): Promise<FailedJob[]> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref, per_page: 100 });
    const failed = data.check_runs
      .filter((r) => r.conclusion === "failure" || r.conclusion === "timed_out")
      .slice(0, MAX_FAILED_JOBS);
    return Promise.all(
      failed.map(async (r): Promise<FailedJob> => {
        const job = r.name;
        if (r.app?.slug !== "github-actions")
          return { job, steps: [], unavailable: `not a GitHub Actions job, see ${r.html_url}` };
        let steps: FailedJob["steps"] = [];
        try {
          // An Actions check run and its job share their id.
          const target = { owner, repo, job_id: Number(r.id) };
          const { data: details } = await this.octokit.rest.actions.getJobForWorkflowRun(target);
          steps = (details.steps ?? [])
            .filter((s) => s.conclusion === "failure" || s.conclusion === "timed_out")
            .map((s) => ({
              name: s.name,
              startedAt: s.started_at ?? null,
              completedAt: s.completed_at ?? null,
            }));
          const { data: log } = await this.octokit.rest.actions.downloadJobLogsForWorkflowRun(target);
          return { job, steps, log: logText(log) };
        } catch (e) {
          return { job, steps, unavailable: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }

  /**
   * Run again the failed and cancelled jobs of the workflow runs behind a ref's unsuccessful checks: jobs that never
   * started (no runner, billing) as well as a failure that may be flaky (FIX-97).
   */
  async rerunUnsuccessful(fullName: string, ref: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref });
    const suites = new Set(
      data.check_runs
        .filter((r) => UNSUCCESSFUL.has(r.conclusion ?? ""))
        .flatMap((r) => (r.check_suite ? [r.check_suite.id] : [])),
    );
    for (const check_suite_id of suites) {
      const runs = await this.octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, check_suite_id });
      for (const run of runs.data.workflow_runs)
        if (UNSUCCESSFUL.has(run.conclusion ?? ""))
          await requestRerun(`run ${run.id} of ${ref} in ${fullName}`, () =>
            this.octokit.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id }),
          );
    }
  }

  /** Run again the failed jobs of the workflow runs behind a ref's failed checks (a flaky test passes then). */
  async rerunFailed(fullName: string, ref: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.checks.listForRef({ owner, repo, ref, per_page: 100 });
    const suites = new Set(
      data.check_runs
        .filter((r) => r.conclusion === "failure" || r.conclusion === "timed_out")
        .flatMap((r) => (r.check_suite ? [r.check_suite.id] : [])),
    );
    for (const check_suite_id of suites) {
      const runs = await this.octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, check_suite_id });
      for (const run of runs.data.workflow_runs)
        if (run.conclusion === "failure" || run.conclusion === "timed_out")
          await requestRerun(`run ${run.id} of ${ref} in ${fullName}`, () =>
            this.octokit.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id }),
          );
    }
  }

  /**
   * The raw GitHub records of a ref's CI (its commit's workflow runs, their jobs of every attempt and the annotations
   * of the jobs that did not pass), for the CI classifier (ci/classify.ts), which validates them.
   */
  async ciPayloads(fullName: string, ref: string): Promise<unknown> {
    const { owner, repo } = this.split(fullName);
    const sha = /^[0-9a-f]{40}$/.test(ref)
      ? ref
      : (await this.octokit.rest.repos.getCommit({ owner, repo, ref })).data.sha;
    const runs = (
      await this.octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, head_sha: sha, per_page: 20 })
    ).data;
    // The latest run of each workflow: older ones were superseded by a push or a re-run.
    const seen = new Set<number>();
    const current = runs.workflow_runs.filter((r) => {
      if (seen.has(r.workflow_id)) return false;
      seen.add(r.workflow_id);
      return true;
    });
    const jobs = [];
    const annotations: Record<string, unknown[]> = {};
    for (const run of current) {
      const page = (
        await this.octokit.rest.actions.listJobsForWorkflowRun({
          owner,
          repo,
          run_id: run.id,
          filter: "all",
          per_page: 100,
        })
      ).data;
      jobs.push(page);
      for (const job of page.jobs)
        if (job.status === "completed" && job.conclusion !== "success" && job.conclusion !== "skipped")
          annotations[String(job.id)] = (
            await this.octokit.rest.checks.listAnnotations({ owner, repo, check_run_id: job.id })
          ).data;
    }
    return { runs: { ...runs, workflow_runs: current }, jobs, annotations };
  }

  /**
   * Squash-merge a pull request. A refusal is not the last word: GitHub answers "Merge already in progress" for a
   * merge that then lands, and refuses to merge twice. So a pull request that is merged counts as success.
   */
  async squashMerge(fullName: string, number: number, title: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    try {
      await this.octokit.rest.pulls.merge({
        owner,
        repo,
        pull_number: number,
        merge_method: "squash",
        commit_title: title,
      });
    } catch (refusal) {
      const inProgress = refusal instanceof Error && /merge already in progress/i.test(refusal.message);
      await this.confirmMerged(fullName, number, refusal, inProgress ? MERGE_CHECKS : 1);
    }
  }

  /** Return once the pull request is merged; throw `refusal` when it is still not after `checks` looks. */
  private async confirmMerged(
    fullName: string,
    number: number,
    refusal: unknown,
    checks: number,
  ): Promise<void> {
    let failedCheck: unknown;
    for (let check = 1; check <= checks; check++) {
      if (check > 1) await new Promise((resolve) => setTimeout(resolve, MERGE_CHECK_MS));
      try {
        if ((await this.pullRequestState(fullName, number)) === "merged") return;
        failedCheck = undefined;
      } catch (error) {
        failedCheck = error;
      }
    }
    if (failedCheck === undefined) throw refusal;
    throw new Error(
      `${String(refusal)}; could not check whether #${number} is merged: ${String(failedCheck)}`,
      {
        cause: refusal,
      },
    );
  }

  /** The commit a merged pull request left on its base branch (its squash commit). */
  async mergeCommit(fullName: string, number: number): Promise<string> {
    const { owner, repo } = this.split(fullName);
    const { data } = await this.octokit.rest.pulls.get({ owner, repo, pull_number: number });
    if (!data.merged || !data.merge_commit_sha) throw new Error(`#${number} in ${fullName} is not merged`);
    return data.merge_commit_sha;
  }

  /** Close one pull request, with a comment first that says why. */
  async closePullRequest(fullName: string, number: number, comment: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.comment(fullName, number, comment);
    await this.octokit.rest.pulls.update({ owner, repo, pull_number: number, state: "closed" });
  }

  /** The commit a tag points to, or null when the repository has no such tag. */
  async tagCommit(fullName: string, tag: string): Promise<string | null> {
    const { owner, repo } = this.split(fullName);
    try {
      const { data } = await this.octokit.rest.git.getRef({ owner, repo, ref: `tags/${tag}` });
      return data.object.sha;
    } catch (e) {
      if (e instanceof RequestError && e.status === 404) return null;
      throw e;
    }
  }

  /** A lightweight tag on a commit. */
  async createTag(fullName: string, tag: string, sha: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.git.createRef({ owner, repo, ref: `refs/tags/${tag}`, sha });
  }

  /** Whether the repository has a GitHub release for the tag. */
  async hasRelease(fullName: string, tag: string): Promise<boolean> {
    const { owner, repo } = this.split(fullName);
    try {
      await this.octokit.rest.repos.getReleaseByTag({ owner, repo, tag });
      return true;
    } catch (e) {
      if (e instanceof RequestError && e.status === 404) return false;
      throw e;
    }
  }

  /**
   * Publish a GitHub release. Without `kind`, GitHub's defaults; a stable release is marked as the latest, any other
   * kind is a pre-release.
   */
  async createRelease(
    fullName: string,
    tag: string,
    notes: string,
    kind?: { stable: boolean },
  ): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.repos.createRelease({
      owner,
      repo,
      tag_name: tag,
      name: tag,
      body: notes,
      ...(kind ? { prerelease: !kind.stable, make_latest: kind.stable ? "true" : "false" } : {}),
    });
  }

  /** Delete a tag's GitHub release; nothing when it has none. */
  async deleteRelease(fullName: string, tag: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    const found = await this.octokit.rest.repos.getReleaseByTag({ owner, repo, tag }).catch((e: unknown) => {
      if (e instanceof RequestError && e.status === 404) return null;
      throw e;
    });
    if (found) await this.octokit.rest.repos.deleteRelease({ owner, repo, release_id: found.data.id });
  }

  async deleteTag(fullName: string, tag: string): Promise<void> {
    const { owner, repo } = this.split(fullName);
    await this.octokit.rest.git.deleteRef({ owner, repo, ref: `tags/${tag}` });
  }
}
