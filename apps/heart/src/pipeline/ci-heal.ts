import type { Card, Project } from "@boros/shared";
import type { CheckRun } from "../core/backend";
import { Git } from "../git";
import { ciBrief, readCiFailure } from "../github/ci-log";
import type { References } from "../project/references";
import type { Tested } from "../queue/queue";
import type { FangReport } from "../sessions/protocol";
import {
  ciFixMessage,
  type FailedJob,
  failedJobsText,
  MAX_CI_FIXES,
  saysUnrelated,
  touchedBaseTests,
} from "./ci-fix";
import { failedConclusion, failedTests, testFile } from "./ci-record";
import { type BlockCause, RETRIES, type RecoveryPlan } from "./recovery";
import type { CardRunner } from "./runner";
import { bringUpToDate, resolutionChanges } from "./runner/merging";
import { ciLogKey, errorText, type Outcome, withFacts } from "./runner/support";
import { scopeMatcher } from "./write-request";

/**
 * How many times a card's failed jobs run once more only because they are known flaky or quarantined (FIX-250). Past
 * it the failure is the fang's to fix: a flaky verdict every push is a real failure taken for a flaky job.
 */
export const MAX_FLAKY_RERUNS = 2;

/** The references a card's run checked out for its fang and reviewer. */
export type CheckedOutReferences = Awaited<ReturnType<References["checkoutAll"]>>;

/** CI as read once it finished: each job on the branch's latest commit, failed ones with their log and tests. */
export interface CiRead {
  sha: string;
  runs: Array<
    FailedJob & { sha: string; conclusion: string; startedAt?: string | null; completedAt?: string | null }
  >;
  /** Jobs that ran until their `timeout-minutes` stopped them (FIX-254), with the limit. */
  timeouts?: Array<{ job: string; minutes: number; step: string | null }>;
}

/** What a fang is told about jobs that hit their timeout: the job, the limit, and where to look. */
export function timeoutNote(timeouts: NonNullable<CiRead["timeouts"]>): string {
  const lines = timeouts.map(
    (t) =>
      `- \`${t.job}\` ran until its limit of ${t.minutes} minutes stopped it${t.step ? `, in step \`${t.step}\`` : ""}.`,
  );
  return `These jobs hit their timeout and were cancelled, so the end of the log is the last thing they did: a test or step that hangs or runs far too long.\n${lines.join("\n")}`;
}

/** What one turn of the merge lock found: merged, or why the card cannot merge now. */
type MergeStep =
  | { kind: "merged" }
  | { kind: "cancelled" }
  /** `conflicts`: the files the squashed branch conflicts on, for its fang; empty when it cannot be resolved there. */
  | { kind: "conflict"; conflicts: string[] }
  | { kind: "ci_cancelled" }
  | { kind: "ci_failed"; ci: CiRead | null }
  | { kind: "unverified"; missing: string[]; sha: string }
  /** It turned a merge queue batch red (FIX-57): these checks failed with it on top of the cards ahead. */
  | { kind: "queue_red"; checks: string[] };

/** What a swallow needs to merge a card, or to heal its red pull request first. */
export interface HealInput {
  project: Project;
  card: Card;
  risk: Card["risk"];
  git: Git;
  worktree: string;
  branch: string;
  base: string;
  /** The default branch's name, for the fang's conflict turn. */
  defaultBranch: string;
  hasRemote: boolean;
  pr: { number: number; url: string };
  fang: string;
  report: FangReport;
  firstPass: boolean;
  /** Set when the card's fang is live and may fix a red pull request; absent, a red one stops the card. */
  fix?: { references: CheckedOutReferences };
}

/** How the merge ended: merged, stopped already, or not merged for a reason the swallow stops the card with. */
export type HealOutcome =
  | { kind: "merged"; firstPass: boolean }
  | { kind: "ended"; outcome: Outcome }
  | {
      kind: "unmerged";
      why: "conflict" | "ci_cancelled" | "ci_failed";
      /** Set when the merge queue found it the culprit of a red batch: the checks that failed. */
      queue?: string[];
    };

/** Self-healing CI (HEART-29): the merge of a card whose pull request may be red, and the fixes that heal it. */
export class RunnerCi {
  /**
   * Merge one at a time, only with green (or absent) checks. A red pull request is healed first: known flaky jobs
   * alone run once more; otherwise the fang gets the failure log and fixes it, up to MAX_CI_FIXES failed attempts,
   * and the card merges only once the jobs that failed pass on the fix. The fix runs outside the merge lock, so
   * other cards merge meanwhile. A branch that conflicts with the default branch even squashed is resolved the same
   * way (FIX-238): the lock is released, the fang resolves the conflicts, the resolution is pushed, and the merge is
   * tried again once CI passed on it, up to the conflict's retries.
   */
  async mergeHealing(this: CardRunner, m: HealInput): Promise<HealOutcome> {
    const { project, card, worktree, branch, base, hasRemote, pr } = m;
    const wt = new Git(worktree);
    const ended = async (outcome: Promise<Outcome>) => ({ kind: "ended" as const, outcome: await outcome });
    let firstPass = m.firstPass;
    /** Jobs that failed before the last fix: they must pass on the fix commit before the card merges. */
    let mustPass: string[] = [];
    /** Check runs run again: until CI shows newer runs of their jobs, what it shows is not their result. */
    let stale = new Set<number>();
    /** Commits whose known flaky jobs already ran once more. */
    const rerunOn = new Set<string>();
    /** Re-runs made only because the failed jobs were known flaky (capped by MAX_FLAKY_RERUNS). */
    let flakyReruns = 0;
    let failedFixes = 0;
    let fixPushed = false;
    let rejected: string | undefined;
    const evidence: string[] = [];
    let red: CiRead | null = null;
    /** Conflicts found in the merge lock that the fang resolved in this run. */
    let resolutions = 0;
    /** A failed job whose failed tests are all quarantined (FIX-139): it never blocks the card on its own. */
    const quarantinedOnly = (r: CiRead["runs"][number]) =>
      r.failedTests.length > 0 &&
      r.failedTests.every((t) => this.ci.isQuarantined(project.slug, card.repo, t, this.clock()));
    for (;;) {
      if (this.cancelledWhy(project, card))
        return await ended(this.cancelled(project, card, m.fang, worktree));
      if (!red) {
        const lockStep = async (tested: Tested | null): Promise<MergeStep> => {
          if (this.cancelledWhy(project, card)) return { kind: "cancelled" };
          const title = `${card.type}(${card.id}): ${card.title}`;
          if (hasRemote) {
            // Another card may have merged meanwhile: bring the branch up to date.
            await m.git.tryRun("fetch", "origin");
            // Started from a queued dependency that was dropped since: its work leaves this branch (FIX-57).
            if (!(await this.offDroppedBase(project, card, wt, base)))
              return { kind: "conflict", conflicts: [] };
            // New migrations take their numbers now, after those already merged (FIX-108, ADR 0057). A failed
            // renumbering stops the card; a conflict left once squashed goes to its fang, outside the lock (FIX-238).
            const up = await bringUpToDate(wt, worktree, base, title);
            if (!up.ok) return { kind: "conflict", conflicts: up.conflicts ?? [] };
            await wt.run("push", "--force-with-lease", "origin", branch);
          }
          // CI passed on it together with the cards ahead (FIX-57): it merges without waiting for its own run, unless
          // the repository requires one, which it then waits for. Only on the very tree CI passed on (#558): if the
          // default branch moved since, its own CI runs as for any merge.
          const tree = tested?.tree ? (await wt.tryRun("rev-parse", "HEAD^{tree}")).out.trim() : "";
          if (tested?.tree && tree === tested.tree) {
            this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
            if (this.cancelledWhy(project, card)) return { kind: "cancelled" };
            const merged = await this.d.backend
              .merge(project, card, pr.number, title)
              .then(() => true)
              .catch(() => false);
            if (merged) return { kind: "merged" };
          }
          const finished = await this.finishedCi(project, card, branch, stale);
          stale = new Set();
          if (finished.state === "cancelled") return { kind: "ci_cancelled" };
          if (finished.state === "failure") {
            // Failed again after its one re-run, only in quarantined tests (FIX-139): it counts as green, and the
            // failure goes to the tests' owner cards.
            const ci = finished.ci;
            const failedRuns = ci?.runs.filter((r) => failedConclusion(r.conclusion)) ?? [];
            if (!ci || !rerunOn.has(ci.sha) || failedRuns.length === 0 || !failedRuns.every(quarantinedOnly))
              return { kind: "ci_failed", ci };
            await this.quarantinedAgain(project, card, ci.sha, failedRuns);
          }
          if (mustPass.length > 0) {
            const passed = new Set(
              (finished.ci?.runs ?? [])
                .filter(
                  (r) => r.conclusion === "success" || (failedConclusion(r.conclusion) && quarantinedOnly(r)),
                )
                .map((r) => r.job),
            );
            const missing = mustPass.filter((job) => !passed.has(job));
            if (missing.length > 0) return { kind: "unverified", missing, sha: finished.ci?.sha ?? "" };
          }
          // CI passed: an earlier failure's log no longer says anything about the work.
          this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
          if (this.cancelledWhy(project, card)) return { kind: "cancelled" };
          await this.d.backend.merge(project, card, pr.number, title);
          return { kind: "merged" };
        };
        const step: MergeStep = await this.queueTurn(m, lockStep, mustPass.length > 0);
        if (step.kind === "queue_red") return { kind: "unmerged", why: "ci_failed", queue: step.checks };
        if (step.kind === "merged") return { kind: "merged", firstPass };
        if (step.kind === "cancelled") return await ended(this.cancelled(project, card, m.fang, worktree));
        if (step.kind === "unverified")
          return await ended(
            this.stop(
              project,
              card,
              m.fang,
              worktree,
              `The jobs that failed before the fix did not pass on the fix commit ${step.sha.slice(0, 12)}: ${step.missing.join(", ")} did not run or did not succeed.`,
              "ci_failed",
            ),
          );
        if (
          step.kind === "conflict" &&
          step.conflicts.length > 0 &&
          m.fix &&
          resolutions < RETRIES.conflict
        ) {
          resolutions++;
          firstPass = false;
          const resolved = await this.resolveLockConflict({ ...m, fix: m.fix }, step.conflicts, resolutions);
          if (resolved) return { kind: "ended", outcome: resolved };
          continue;
        }
        const failed =
          step.kind === "ci_failed"
            ? (step.ci?.runs.filter((r) => failedConclusion(r.conclusion)) ?? [])
            : [];
        if (step.kind !== "ci_failed" || !step.ci || failed.length === 0)
          return { kind: "unmerged", why: step.kind };
        // Without a live fang only a failure of quarantined tests alone is handled here: it runs once more.
        if (!m.fix && (rerunOn.has(step.ci.sha) || !failed.every(quarantinedOnly)))
          return { kind: "unmerged", why: step.kind };
        red = step.ci;
      }
      const failed = red.runs.filter((r) => failedConclusion(r.conclusion));
      const seen = `Commit ${red.sha.slice(0, 12)}:\n${failedJobsText(failed)}`;
      if (evidence.at(-1) !== seen) evidence.push(seen);
      // Only known flaky jobs, or quarantined tests (FIX-139), failed: they run once more on the same commit instead of
      // starting a fix.
      if (
        !rerunOn.has(red.sha) &&
        flakyReruns < MAX_FLAKY_RERUNS &&
        failed.every((r) => this.ci.isFlakyJob(project.slug, card.repo, r.job) || quarantinedOnly(r))
      ) {
        rerunOn.add(red.sha);
        flakyReruns++;
        this.d.tell(
          project.slug,
          m.fang,
          `CI failed only in known flaky jobs or quarantined tests (${failed.map((r) => r.job).join(", ")}): boros runs them once more on ${red.sha.slice(0, 12)}.`,
        );
        await this.d.backend.rerunCheckRuns(
          project,
          card,
          failed.map((r) => r.runId),
        );
        stale = new Set(failed.map((r) => r.runId));
        red = null;
        continue;
      }
      // A fix whose CI failed (beyond a rerun of known flaky jobs) is a failed attempt.
      if (fixPushed) {
        fixPushed = false;
        failedFixes++;
        rejected = "CI still failed on it.";
      }
      if (!m.fix) return { kind: "unmerged", why: "ci_failed" };
      if (failedFixes >= MAX_CI_FIXES)
        return await ended(this.stopCiFixes(project, card, m.fang, worktree, evidence));
      firstPass = false;
      const fixed = await this.fixCi({
        ...m,
        fix: m.fix ?? { references: [] },
        red,
        failed,
        attempt: failedFixes + 1,
        rejected,
      });
      if (fixed.kind === "stopped") return { kind: "ended", outcome: fixed.outcome };
      rejected = undefined;
      if (fixed.kind === "rejected") {
        failedFixes++;
        rejected = fixed.why;
        evidence.push(`Fix attempt rejected: ${fixed.why}`);
        if (failedFixes >= MAX_CI_FIXES)
          return await ended(this.stopCiFixes(project, card, m.fang, worktree, evidence));
        continue;
      }
      if (fixed.kind === "unrelated") {
        // The fang says the failure is not its change: the failed jobs run once more on the same commit.
        rerunOn.add(red.sha);
        await this.d.backend.rerunCheckRuns(
          project,
          card,
          failed.map((r) => r.runId),
        );
        const again = await this.finishedCi(project, card, branch, new Set(failed.map((r) => r.runId)));
        const still = (again.ci?.runs ?? []).filter((r) => failedConclusion(r.conclusion));
        if (again.state !== "failure" || !again.ci || still.length === 0) {
          this.d.tell(
            project.slug,
            m.fang,
            `The failed jobs passed when run once more: ${failed.map((r) => r.job).join(", ")} are marked flaky.`,
          );
          red = null;
          continue;
        }
        failedFixes++;
        rejected =
          "the failed jobs failed again when run once more on the same commit, so the failure is not unrelated to the change.";
        evidence.push("Reported unrelated to the change, then failed again when run once more:");
        red = again.ci;
        continue;
      }
      mustPass = failed.map((r) => r.job);
      fixPushed = true;
      red = null;
    }
  }

  /**
   * The card's turn in the merge queue (FIX-57): its merge step runs once the cards ahead of it merged, or together
   * with the cards it was tested with. Without a queue, the step only takes the merge lock. `solo`: its own CI must
   * pass (jobs that failed before a fix), so it is never tested only in a batch.
   */
  async queueTurn(
    this: CardRunner,
    m: HealInput,
    lockStep: (tested: Tested | null) => Promise<MergeStep>,
    solo: boolean,
  ): Promise<MergeStep> {
    const queue = this.d.queue;
    if (!queue) return await this.d.mergeLock(() => lockStep(null));
    const { project, card } = m;
    // Its files are its own work: read against its queued dependency's commit when it started from one.
    const from = this.queueBaseOf(project.slug, card.id)?.sha ?? m.base;
    const entry = await this.queueEntry(project, card, new Git(m.worktree), from, m.pr, solo);
    const turn = await queue.turn(entry, lockStep, (r) =>
      r.kind === "merged" ? null : `it did not merge: ${r.kind.replace("_", " ")}`,
    );
    if (turn.kind === "ran") return turn.result;
    if (turn.kind === "red") return { kind: "queue_red", checks: turn.checks };
    // Left the queue before its turn: only a cancellation (or a drop, which cancels) takes it out.
    const active = this.active.get(`${project.slug}/${card.id}`);
    if (active && !active.cancelled) active.cancelled = turn.reason;
    return { kind: "cancelled" };
  }

  /**
   * Wait for CI on the branch to finish and record each of its jobs. While CI still shows a check run in `stale` (one
   * run again, whose new run has not appeared yet), it waits on, up to the checks timeout.
   */
  async finishedCi(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
    stale: ReadonlySet<number>,
  ): Promise<{ state: "success" | "failure" | "cancelled" | "none"; ci: CiRead | null }> {
    const deadline = this.clock().getTime() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    for (;;) {
      const state = await this.waitForChecks(project, card, branch);
      if (state === "none" || state === "cancelled") return { state, ci: null };
      const runs = await this.d.backend.checkRuns(project, card, branch);
      if (runs && stale.size > 0 && runs.some((r) => stale.has(r.id)) && this.clock().getTime() <= deadline) {
        await new Promise((r) => setTimeout(r, this.d.checksPollMs ?? 20_000));
        continue;
      }
      if (!runs) return { state, ci: null };
      // A job cancelled at its timeout, or cancelled again after its one re-run, is the card's failure (FIX-254): it is
      // read like a failed job, with its log, so the fang's turn names it.
      if (state === "failure" && runs.some((r) => r.conclusion === "cancelled")) {
        const verdict = await this.ciVerdict(project, card, branch);
        const timeouts = verdict?.kind === "code" ? (verdict.timeouts ?? []) : [];
        const ci = await this.recordCi(
          project,
          card,
          branch,
          runs.map((r) =>
            r.conclusion === "cancelled"
              ? { ...r, conclusion: timeouts.some((t) => t.job === r.name) ? "timed_out" : "failure" }
              : r,
          ),
        );
        return { state, ci: timeouts.length > 0 ? { ...ci, timeouts } : ci };
      }
      return { state, ci: await this.recordCi(project, card, branch, runs) };
    }
  }

  /**
   * Record CI's finished jobs, with the failed tests read from each failed job's log, best effort. A job that passes
   * on a commit it failed on is marked flaky by the record; the fang's chat says so.
   */
  async recordCi(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
    runs: CheckRun[],
  ): Promise<CiRead> {
    const read: CiRead["runs"] = [];
    for (const r of runs) {
      if (r.conclusion === null) continue;
      let log = "";
      if (failedConclusion(r.conclusion)) {
        log = await this.d.backend.checkLog(project, card, r.id).catch((e: unknown) => {
          this.d.notify(
            "heart.problem",
            `Could not read the CI log of ${card.id}`,
            `job ${r.name} (${r.id}): ${errorText(e)}`.slice(0, 200),
          );
          return "";
        });
      }
      read.push({
        runId: r.id,
        job: r.name,
        sha: r.sha,
        conclusion: r.conclusion,
        failedTests: log ? failedTests(log) : [],
        startedAt: r.startedAt ?? null,
        completedAt: r.completedAt ?? null,
        log,
      });
    }
    const flaky = this.ci.recordRuns(project.slug, card.repo, card.id, branch, read);
    const fang = this.fangOf(project.slug, card.id);
    if (flaky.jobs.length > 0 && fang)
      this.d.tell(
        project.slug,
        fang,
        `Marked flaky (failed, then passed on the same commit): ${flaky.jobs.join(", ")}.`,
      );
    if (flaky.tests.length > 0) await this.quarantineTests(project, card, flaky.tests);
    return { sha: runs.find((r) => r.sha)?.sha ?? "", runs: read };
  }

  /**
   * Quarantine tests that failed, then passed on the same commit (FIX-139), until the configured number of days from
   * now, each with one owner FIX card: an earlier quarantine's owner is kept (and hears that the test is back, with its
   * count); a new one is filed as a follow-up of this card, deduplicated against the open cards. A test already
   * quarantined stays as it is. Never fails the card: a failure to file or comment is reported as a heart problem.
   */
  async quarantineTests(
    this: CardRunner,
    project: Project,
    card: Card,
    tests: Array<{ test: string; job: string; sha: string }>,
  ): Promise<void> {
    const days = this.d.settings.get().quality.flakyQuarantineDays;
    if (days <= 0) return;
    const now = this.clock();
    const until = new Date(now.getTime() + days * 24 * 60 * 60_000);
    const fang = this.fangOf(project.slug, card.id);
    for (const t of tests) {
      if (this.ci.isQuarantined(project.slug, card.repo, t.test, now)) continue;
      const known = this.ci.quarantineOf(project.slug, card.repo, t.test);
      const owner = known?.owner ?? (await this.fileQuarantineOwner(project, card, t, until, fang ?? ""));
      const { quarantine } = this.ci.quarantine(project.slug, card.repo, t.test, owner, now, until);
      if (fang)
        this.d.tell(
          project.slug,
          fang,
          `Quarantined until ${until.toISOString().slice(0, 10)} (failed, then passed on ${t.sha.slice(0, 12)}): ${t.test}${owner ? `, owned by ${owner}` : ""}.`,
        );
      if (known && owner)
        await this.commentOwner(
          project,
          owner,
          `### Flaky again: back in quarantine\n\n\`${t.test}\` failed, then passed on commit ${t.sha.slice(0, 12)} (job ${t.job}, card ${card.id}) after its quarantine expired. It is quarantined again until ${until.toISOString().slice(0, 10)}.\n\n- Flaky failures so far: ${quarantine.failures}\n- Times quarantined: ${quarantine.entries}`,
        );
    }
  }

  /** File the owner card of a new quarantine as a follow-up finding; null when the test names no file or filing fails. */
  async fileQuarantineOwner(
    this: CardRunner,
    project: Project,
    card: Card,
    t: { test: string; job: string; sha: string },
    until: Date,
    fang: string,
  ): Promise<string | null> {
    const path = testFile(t.test);
    if (!path || !this.d.followUps) return null;
    const finding = {
      title: `Flaky test: ${t.test}`.slice(0, 120),
      path,
      detail:
        `\`${t.test}\` failed, then passed on the same commit ${t.sha.slice(0, 12)} (CI job ${t.job}, card ${card.id}). boros quarantined it until ${until.toISOString().slice(0, 10)}: a CI failure of only quarantined tests runs once more and never blocks a card, and each one is added to this card. Make the test deterministic (find what it races on or depends on) without skipping or weakening it.`.slice(
          0,
          2_000,
        ),
    };
    const ids = await this.d.followUps(project, card, [finding], fang, "none").catch((e: unknown) => {
      this.d.notify(
        "heart.problem",
        `Could not file the owner card of a flaky test of ${card.id}`,
        `${t.test}: ${errorText(e)}`.slice(0, 200),
      );
      return [] as string[];
    });
    return ids[0] ?? null;
  }

  /**
   * CI failed again after its one re-run, only in quarantined tests (FIX-139): each test counts one more flaky failure,
   * and its owner card hears of it, with the count.
   */
  async quarantinedAgain(
    this: CardRunner,
    project: Project,
    card: Card,
    sha: string,
    runs: CiRead["runs"],
  ): Promise<void> {
    const fang = this.fangOf(project.slug, card.id);
    const tests = [...new Set(runs.flatMap((r) => r.failedTests))];
    if (fang)
      this.d.tell(
        project.slug,
        fang,
        `CI failed again on ${sha.slice(0, 12)} only in quarantined tests (${tests.join(", ")}): it does not block this card.`,
      );
    for (const r of runs)
      for (const test of r.failedTests) {
        const q = this.ci.countFailure(project.slug, card.repo, test);
        if (!q?.owner) continue;
        await this.commentOwner(
          project,
          q.owner,
          `### Flaky again in quarantine\n\n\`${test}\` failed twice on commit ${sha.slice(0, 12)} (job ${r.job}, card ${card.id}); the card was not blocked, since the test is quarantined until ${q.expiresAt.slice(0, 10)}.\n\n- Flaky failures so far: ${q.failures}`,
        );
      }
  }

  /** Comment on a card by id; a failure is reported as a heart problem, never thrown. */
  async commentOwner(this: CardRunner, project: Project, owner: string, body: string): Promise<void> {
    try {
      const card = (await this.d.backend.listCards(project)).find((c) => c.id === owner);
      if (!card) throw new Error(`card ${owner} not found`);
      await this.d.backend.comment(project, card, body);
    } catch (e) {
      this.d.notify("heart.problem", `Could not comment on ${owner}`, errorText(e).slice(0, 200));
    }
  }

  /**
   * The masked log of the failed jobs, read again from the branch's CI, when a failed job's own log came back empty
   * (the check run of an earlier attempt of the run no longer has one). "" when every log was read.
   */
  async missingLogs(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
    failed: CiRead["runs"],
  ): Promise<string> {
    if (failed.every((r) => r.log !== "")) return "";
    const read = this.d.failedJobs;
    return ciBrief(await readCiFailure(read && (() => read(project, card, branch))));
  }

  /**
   * One attempt to fix a red pull request, outside the merge lock: the fang gets the failed jobs and their logs. A
   * fix that, in a test file of the default branch, changes, deletes or adds lines among the default branch's own (the
   * card's own lines may be rewritten), or a fix that changes nothing, is rejected and undone; one that stands is
   * reviewed and pushed. The fang may report the failure unrelated to its change instead.
   */
  async fixCi(
    this: CardRunner,
    m: HealInput & {
      fix: { references: CheckedOutReferences };
      red: CiRead;
      failed: CiRead["runs"];
      attempt: number;
      rejected?: string;
    },
  ): Promise<
    | { kind: "pushed" }
    | { kind: "rejected"; why: string }
    | { kind: "unrelated" }
    | { kind: "stopped"; outcome: Outcome }
  > {
    const { project, card, worktree, base, fang } = m;
    const wt = new Git(worktree);
    const stopped = (outcome: Outcome) => ({ kind: "stopped" as const, outcome });
    const before = await wt.head();
    this.d.notify(
      "card.review_changes",
      `${card.id}: CI failed, fixing`,
      `Attempt ${m.attempt} of ${MAX_CI_FIXES}: ${m.failed.map((r) => r.job).join(", ")}`,
      `/p/${project.slug}`,
    );
    await this.d.setCardStatus(project, this.current(project, card), "in_progress");
    this.d.sessions.setPhase(fang, "fix");
    const report = await this.converse(
      project,
      card,
      fang,
      worktree,
      withFacts(
        [
          ciFixMessage({
            sha: m.red.sha,
            attempt: m.attempt,
            jobs: m.failed,
            protocol: [
              m.red.timeouts && m.red.timeouts.length > 0 ? timeoutNote(m.red.timeouts) : "",
              this.d.ciFixProtocol?.() ?? "",
            ]
              .filter((x) => x !== "")
              .join("\n\n"),
            rejected: m.rejected,
          }),
          await this.missingLogs(project, card, m.branch, m.failed),
        ]
          .filter((x) => x !== "")
          .join("\n\n"),
        await this.relatedFacts(project, card, worktree),
      ),
    );
    if (!report || this.cancelledWhy(project, card))
      return stopped(await this.cancelled(project, card, fang, worktree));
    await this.followUp(project, card, report.findings, fang, worktree, base);
    if (report.status !== "done")
      return stopped(await this.stop(project, card, fang, worktree, report.summary, this.blockCause(report)));
    const said =
      this.d.sessions
        .messages(fang)
        .filter((x) => x.role === "assistant")
        .at(-1)?.text ?? "";
    await wt.commitAll(report.commitMessage ?? `fix(${card.id}): make CI pass`);
    if (saysUnrelated(said) && (await wt.head()) === before) return { kind: "unrelated" };
    await this.recordDecisions(project, card, report, fang);
    this.keepLessons(project, card, report);
    const undo = async (why: string) => {
      await wt.run("reset", "--hard", before);
      this.d.tell(project.slug, fang, `boros rejected the fix: ${why}`);
      return { kind: "rejected" as const, why };
    };
    if ((await wt.head()) === before) return await undo("it changed nothing.");
    const guard = async () => {
      const current = this.current(project, card);
      const outside = (await wt.changedFiles(base)).filter((f) => !scopeMatcher(current)(f));
      if (outside.length > 0)
        return stopped(
          await this.stop(
            project,
            card,
            fang,
            worktree,
            `Changed files outside the write scope: ${outside.join(", ")}`,
            "out_of_scope",
            outside,
          ),
        );
      const tests = await touchedBaseTests(wt, base, before);
      if (tests.length > 0)
        return await undo(
          `it modifies or deletes test files of the default branch (${tests.join(", ")}): in them it changes, deletes or adds lines among the default branch's own. Fix the code; in those files change only the lines your card added.`,
        );
      return null;
    };
    const first = await guard();
    if (first) return first;
    const reviewed = await this.reviewRounds({
      project,
      card,
      risk: m.risk,
      worktree,
      base,
      branch: m.branch,
      hasRemote: m.hasRemote,
      fang,
      references: m.fix.references,
      pr: m.pr.number,
      push: false,
    });
    if (reviewed.kind === "stopped") return reviewed;
    const second = await guard();
    if (second) return second;
    if (m.hasRemote) await wt.push(m.branch, { rewritten: true });
    // A card with an irreversible step merges only the files the user approved: a fix changes them, so it asks again.
    const step = await this.irreversibleStep(card, wt, base);
    if (step !== null) {
      const approval = await this.waitForApproval(project, card, {
        step,
        git: m.git,
        worktree: wt,
        base,
        branch: m.branch,
        pr: m.pr,
      });
      if (approval.kind === "dropped")
        return stopped(await this.dropToReady(project, card, fang, approval.reason));
      if (approval.kind === "cancelled") return stopped(await this.cancelled(project, card, fang, worktree));
    } else await this.d.setCardStatus(project, this.current(project, card), "review");
    return { kind: "pushed" };
  }

  /**
   * A conflict the merge lock found, resolved outside the lock by the card's live fang in its own session (FIX-238):
   * the branch is rebased onto the default branch again and the conflicts go to the fang with the conflict protocol.
   * A resolution that changes only the conflicted files is pushed as it is; one that changes other files is reviewed
   * first (and, for a card with an irreversible step, approved again). Resolves with the outcome when the card stopped, null
   * when the resolution was pushed and the merge can be tried again.
   */
  async resolveLockConflict(
    this: CardRunner,
    m: HealInput & { fix: { references: CheckedOutReferences } },
    conflicts: string[],
    attempt: number,
  ): Promise<Outcome | null> {
    const { project, card, worktree, base, fang } = m;
    const wt = new Git(worktree);
    if (m.hasRemote) await wt.tryRun("fetch", "--prune", "origin");
    const before = await wt.head();
    this.d.notify(
      "card.review_changes",
      `${card.id}: conflicts at merge, resolving`,
      `Attempt ${attempt} of ${RETRIES.conflict}: ${conflicts.join(", ")}`.slice(0, 200),
      `/p/${project.slug}`,
    );
    await this.d.setCardStatus(project, this.current(project, card), "in_progress");
    this.d.sessions.setPhase(fang, "fix");
    // A retry for a conflict or a failed CI has the protocol in its fang's instructions already.
    const cause = this.retryOf(project.slug, card.id)?.cause;
    const step = await this.rebaseRetry(
      project,
      card,
      fang,
      worktree,
      base,
      m.defaultBranch,
      cause !== "conflict" && cause !== "ci_failed",
    );
    if (step.kind === "cancelled") return await this.cancelled(project, card, fang, worktree);
    if (step.kind === "stopped") return await this.stop(project, card, fang, worktree, step.why, "conflict");
    if (step.report) {
      await this.followUp(project, card, step.report.findings, fang, worktree, base);
      await this.recordDecisions(project, card, step.report, fang);
      this.keepLessons(project, card, step.report);
    }
    const current = this.current(project, card);
    const outside = (await wt.changedFiles(base)).filter((f) => !scopeMatcher(current)(f));
    if (outside.length > 0)
      return await this.stop(
        project,
        card,
        fang,
        worktree,
        `Changed files outside the write scope: ${outside.join(", ")}`,
        "out_of_scope",
        outside,
      );
    // Only the conflicted files changed: the reviewed change is the same, on the new default branch.
    const beyond = await resolutionChanges(wt, before, base);
    const reviewed = beyond === null || beyond.length > 0;
    if (reviewed) {
      this.d.tell(
        project.slug,
        fang,
        `The resolution changed files beyond the conflicts${beyond ? ` (${beyond.join(", ")})` : ""}: it is reviewed before the merge.`,
      );
      const review = await this.reviewRounds({
        project,
        card,
        risk: m.risk,
        worktree,
        base,
        branch: m.branch,
        hasRemote: m.hasRemote,
        fang,
        references: m.fix.references,
        pr: m.pr.number,
        push: false,
      });
      if (review.kind === "stopped") return review.outcome;
    }
    if (m.hasRemote) await wt.push(m.branch, { rewritten: true });
    // A card with an irreversible step merges only the files the user approved: a resolution beyond the conflicts
    // asks again.
    const irreversible = reviewed ? await this.irreversibleStep(card, wt, base) : null;
    if (irreversible !== null) {
      const approval = await this.waitForApproval(project, card, {
        step: irreversible,
        git: m.git,
        worktree: wt,
        base,
        branch: m.branch,
        pr: m.pr,
      });
      if (approval.kind === "dropped") return await this.dropToReady(project, card, fang, approval.reason);
      if (approval.kind === "cancelled") return await this.cancelled(project, card, fang, worktree);
    } else await this.d.setCardStatus(project, this.current(project, card), "review");
    return null;
  }

  /** Stop a card whose red pull request was not fixed in MAX_CI_FIXES attempts: straight to the digest. */
  async stopCiFixes(
    this: CardRunner,
    project: Project,
    card: Card,
    fang: string,
    worktree: string,
    evidence: string[],
  ): Promise<Outcome> {
    const why = `CI still fails after ${MAX_CI_FIXES} fix attempts.\n\n${evidence.join("\n\n")}`;
    return await this.stop(
      project,
      card,
      fang,
      worktree,
      why,
      "ci_failed",
      [],
      "",
      `${MAX_CI_FIXES} fix attempts failed`,
    );
  }

  /** Send a stopped card to the digest at once, with why it has no automatic retry. */
  digestRecovery(
    this: CardRunner,
    project: Project,
    card: Card,
    cause: BlockCause,
    why: string,
    reason: string,
  ): RecoveryPlan | null {
    const store = this.d.recovery;
    if (!store) return null;
    const plan: RecoveryPlan = { kind: "digest", why: reason };
    store.record(project.slug, card.id, cause, why, plan);
    return plan;
  }
}
