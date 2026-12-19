import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { classify } from "../ci/classify";
import {
  cardOfSubject,
  changedSince,
  commitsSince,
  fixCardDraft,
  fixScope,
  flakyCardDraft,
  incidentBrief,
  incidentComment,
  type MainCommit,
  revertBranch,
  testFilesIn,
} from "../ci/incident";
import {
  type InfraState,
  MAIN_INFRA_HOLD,
  type MainFailure,
  type MainState,
  mainBlamed,
  type RedState,
  type RerunState,
  type Revert,
} from "../ci/main-health";
import { Git } from "../git";
import { readCiFailure } from "../github/ci-log";
import type { Heart } from "../heart";
import { sameProblem } from "../pipeline/duplicates";
import type { BlockCause } from "../pipeline/recovery";
import { ciLogKey } from "../pipeline/runner/support";
import { effectiveRisk } from "../scheduler/risk";

type Repo = Project["repos"][number];

/** How often main's CI is read, per repository; a merge or a card's failed CI reads it at once. */
export const MAIN_CHECK_MS = 2 * 60_000;

/**
 * How long origin has to say where main is, read inside the tick (FIX-223): past it git is killed with its ssh, the
 * reading counts as failed and the tick goes on. Tests shorten it.
 */
export const mainRemote = { timeoutMs: 30_000 };

/** The stops a red main causes rather than the card: retried for free once main is green (FIX-110). */
export const MAIN_CAUSES: readonly BlockCause[] = ["ci_failed", "conflict"];

const repoKey = (project: string, repo: string) => `${project}/${repo}`;

/**
 * A red main stops the line (FIX-110): the heart watches each repository's default branch, holds every new card
 * while it is red, files a critical fix that runs first (a revert of the culprit merge if the fix fails), never blames
 * a card for CI main broke, and retries for free what the incident blocked once main is green.
 */
export class HeartMainHealth {
  /** Read main's CI of every repository due for it (each MAIN_CHECK_MS), then follow the open incidents. */
  async watchMain(this: Heart, projects: Project[]): Promise<void> {
    const now = this.now().getTime();
    for (const project of projects)
      for (const repo of project.repos) {
        const key = repoKey(project.slug, repo.name);
        if (now - (this.mainCheckedAt.get(key) ?? Number.NEGATIVE_INFINITY) < MAIN_CHECK_MS) continue;
        await this.observeMain(project, repo);
      }
    await this.followIncidents(projects);
  }

  /** Read main's CI of one repository now and act on what it means; null when main cannot be watched. */
  async observeMain(this: Heart, project: Project, repo: Repo): Promise<MainState | null> {
    const key = repoKey(project.slug, repo.name);
    const running = this.mainReads.get(key);
    if (running) return running;
    const read = this.readMain(project, repo).finally(() => this.mainReads.delete(key));
    this.mainReads.set(key, read);
    return read;
  }

  async readMain(this: Heart, project: Project, repo: Repo): Promise<MainState | null> {
    const key = repoKey(project.slug, repo.name);
    this.mainCheckedAt.set(key, this.now().getTime());
    const backend = this.d.backend;
    if (!backend.refChecks) return null;
    try {
      const git = new Git(repo.path, { remoteTimeoutMs: mainRemote.timeoutMs });
      const branch = await git.defaultBranch();
      const remote = await git.tryRun("ls-remote", "origin", `refs/heads/${branch}`);
      const sha = remote.ok ? /^([0-9a-f]{40})\s/.exec(remote.out)?.[1] : undefined;
      // No remote, or no such branch on it: nothing to watch.
      if (!sha) return null;
      const checks = await backend.refChecks(project, repo.name, sha);
      // A failure for infrastructure reasons only (no runner, a GitHub 5xx, a failed checkout) is not the project's:
      // its failed jobs run again a few times, no incident opens and no card is held until they are spent (boros#1449).
      // An open incident goes on as before: it reads such a failure as nothing new.
      // CI that did not run at all (billing, no runner) stays the CI health's incident (FIX-97): nothing to re-run.
      const infra = checks === "failure" ? await this.mainInfraFailure(repo, sha) : null;
      const settings = this.d.settings.get();
      const event =
        infra === null
          ? this.mainHealth.observe(project.slug, repo.name, sha, checks)
          : infra.didNotRun || this.mainHealth.get(project.slug, repo.name).phase === "red"
            ? this.mainHealth.observe(project.slug, repo.name, sha, "none")
            : this.mainHealth.observeInfra(
                project.slug,
                repo.name,
                sha,
                infra.detail,
                settings.ci.infraReruns,
              );
      switch (event.kind) {
        case "suspect":
          await this.suspectMain(project, repo, event.sha, event.lastGreen);
          break;
        case "red":
          await this.openIncident(project, repo, event.state);
          break;
        case "flaky":
          await this.fileFlaky(project, repo, event.state);
          break;
        case "green":
          if (event.closed) await this.closeIncident(project, repo, event.closed, sha);
          break;
        case "infra_rerun":
          await this.rerunMainInfra(project, repo, event.state, settings.ci.infraReruns);
          break;
        case "infra_exhausted":
          this.holdForMainInfra(project, repo, event.state);
          break;
        case "none":
          break;
      }
      const state = this.mainHealth.get(project.slug, repo.name);
      if (!mainBlamed(state)) {
        const waiting = this.mainWaiters.get(key) ?? [];
        this.mainWaiters.delete(key);
        for (const wake of waiting) wake();
      }
      this.mainWarned.delete(key);
      return state;
    } catch (e) {
      // Main's CI could not be read now (the network, GitHub): the next reading tries again, the log says so once.
      const why = e instanceof Error ? e.message : String(e);
      if (this.mainWarned.get(key) !== why) this.d.log?.warn(`main of ${key}: CI could not be read: ${why}`);
      this.mainWarned.set(key, why);
      return null;
    }
  }

  /**
   * What a failed CI on a commit of main says when it failed for infrastructure reasons only (boros#1421's
   * classification: a GitHub 5xx, a failed checkout, a lost runner, a platform cancellation…), or null: a project
   * failure, or one it cannot tell. `didNotRun`: no job ran at all (billing, no runner, FIX-97), which a re-run cannot
   * change.
   */
  async mainInfraFailure(
    this: Heart,
    repo: Repo,
    sha: string,
  ): Promise<{ detail: string; didNotRun: boolean } | null> {
    try {
      const verdict = classify((await this.d.backend.inspectCi?.(repo, sha)) ?? null);
      if (verdict.kind !== "infrastructure") return null;
      const neverRan = ["billing", "no_runner", "not_started"].includes(verdict.cause) && !verdict.cancelled;
      return { detail: `${verdict.cause}: ${verdict.detail}`, didNotRun: neverRan };
    } catch (e) {
      this.d.log?.warn(`CI of ${repo.name}@${sha.slice(0, 12)} could not be classified: ${String(e)}`);
      return null;
    }
  }

  /**
   * Main failed for infrastructure reasons: its failed jobs run again (boros#1449). A re-run that cannot be asked
   * counts all the same, so a GitHub that refuses them ends in the hold rather than in asking forever.
   */
  async rerunMainInfra(
    this: Heart,
    project: Project,
    repo: Repo,
    state: InfraState,
    max: number,
  ): Promise<void> {
    const where = `main of ${project.slug}/${repo.name}`;
    try {
      if (!this.d.backend.rerunFailedJobs) throw new Error("the backend cannot run failed jobs again");
      await this.d.backend.rerunFailedJobs(project, repo.name, state.sha);
      this.d.log?.warn(
        `${where} failed CI for infrastructure reasons at ${state.sha.slice(0, 12)} (${state.detail}): its failed jobs run again (${state.reruns + 1} of ${max}); no fix card, no card held`,
      );
    } catch (e) {
      this.d.log?.warn(
        `${where}: the failed jobs could not run again (${e instanceof Error ? e.message : String(e)}); counted as re-run ${state.reruns + 1} of ${max}`,
      );
    }
    this.mainHealth.infraRerunning(project.slug, repo.name, state.sha);
  }

  /** Main's infrastructure re-runs are spent and it still fails: new cards wait until its CI passes (boros#1449). */
  holdForMainInfra(this: Heart, project: Project, repo: Repo, state: InfraState): void {
    const detail = `CI of main failed at ${state.sha.slice(0, 12)} for infrastructure reasons since ${state.since} (${state.detail}), and still failed after ${state.reruns} re-run${state.reruns === 1 ? "" : "s"}. No fix card is filed: no code change fixes it. New cards wait until main's CI passes.`;
    this.d.log?.warn(`main of ${project.slug}/${repo.name}: ${MAIN_INFRA_HOLD}. ${detail}`);
    this.digest.recordNote(project.slug, {
      ref: `main-infra:${repo.name}:${state.sha}`,
      title: `${MAIN_INFRA_HOLD} (${repo.name})`,
      detail,
    });
    this.noteForHead(project.slug, `${MAIN_INFRA_HOLD} (${repo.name}). ${detail}`);
    this.tickSoon();
  }

  /** A failure on a green main: its failed jobs run again first. Without a re-run, main is red at once. */
  async suspectMain(
    this: Heart,
    project: Project,
    repo: Repo,
    sha: string,
    lastGreen: string | null,
  ): Promise<void> {
    const backend = this.d.backend;
    const failure = await this.mainFailure(project, repo, sha);
    if (backend.rerunFailedJobs) {
      try {
        await backend.rerunFailedJobs(project, repo.name, sha);
        this.mainHealth.rerunning(project.slug, repo.name, sha, lastGreen, failure);
        this.d.log?.warn(
          `main of ${project.slug}/${repo.name} failed CI at ${sha.slice(0, 12)}: its failed jobs run again before it counts as red`,
        );
        return;
      } catch (e) {
        this.d.log?.warn(
          `main of ${project.slug}/${repo.name}: the failed jobs could not run again (${e instanceof Error ? e.message : String(e)}); main is red`,
        );
      }
    }
    await this.openIncident(
      project,
      repo,
      this.mainHealth.openNow(project.slug, repo.name, sha, lastGreen, failure),
    );
  }

  async mainFailure(this: Heart, project: Project, repo: Repo, sha: string): Promise<MainFailure> {
    const read = this.d.backend.refFailedJobs?.bind(this.d.backend);
    return readCiFailure(read && (() => read(project, repo.name, sha)));
  }

  /**
   * Main is red: the incident opens. Its critical fix is filed with the failing log and the commits since the last
   * green main, and the user is told once.
   */
  async openIncident(this: Heart, project: Project, repo: Repo, state: RedState): Promise<void> {
    this.d.log?.warn(
      `main of ${project.slug}/${repo.name} is red at ${state.sha.slice(0, 12)}: no new card starts until it is green`,
    );
    await this.fileMainFix(project, repo).catch((e) =>
      this.problem(e, `filing the fix for ${repo.name}'s red main`),
    );
    this.notifyIncident(project, repo);
    this.noteForHead(
      project.slug,
      `Main of ${repo.name} is red: no new card starts until it is green. ${this.mainHealth.incident(project.slug, repo.name)?.fixCard ?? "A critical fix"} runs first.`,
    );
    this.tickSoon();
  }

  /** The user hears of an incident once, whatever restarts come between. */
  notifyIncident(this: Heart, project: Project, repo: Repo): void {
    const incident = this.mainHealth.incident(project.slug, repo.name);
    if (!incident || incident.notified) return;
    this.mainHealth.update(project.slug, repo.name, (s) => ({ ...s, notified: true }));
    const fix = incident.fixCard ? `${incident.fixCard} fixes it first` : "a critical fix is filed next";
    this.notify(
      "main.red",
      `Main is red: ${project.slug}/${repo.name}`,
      `CI fails at ${incident.sha.slice(0, 7)}. ${incident.failure.summary.slice(0, 160)} No new card starts; ${fix}.`,
      `/p/${project.slug}/board`,
    );
  }

  /**
   * File the incident's critical fix, unless it has one. Calls that overlap (a tick while a merge's read is still
   * filing) share the filing under way, so an incident never gets two fix cards.
   */
  fileMainFix(this: Heart, project: Project, repo: Repo): Promise<void> {
    const key = repoKey(project.slug, repo.name);
    const running = this.mainFixFilings.get(key);
    if (running) return running;
    const filing = this.fileMainFixOnce(project, repo).finally(() => {
      if (this.mainFixFilings.get(key) === filing) this.mainFixFilings.delete(key);
    });
    this.mainFixFilings.set(key, filing);
    return filing;
  }

  async fileMainFixOnce(this: Heart, project: Project, repo: Repo): Promise<void> {
    const incident = this.mainHealth.incident(project.slug, repo.name);
    if (!incident || incident.fixCard) return;
    const git = new Git(repo.path);
    await git.tryRun("fetch", "origin");
    const lastGreen = incident.lastGreen ?? (await this.lastGreenBefore(project, repo, git, incident.sha));
    const commits = await commitsSince(git, lastGreen, incident.sha);
    const tracked = (await git.tryRun("ls-files")).out.split("\n").filter((f) => f !== "");
    const scope = fixScope(
      await changedSince(git, lastGreen, incident.sha),
      testFilesIn(incident.failure.details, tracked),
    );
    const defaultBranch = await git.defaultBranch();
    const all = await this.backend.listCards(project);
    const [id = ""] = this.cardIds.assign(
      project.slug,
      all.map((c) => c.id),
      ["FIX-?"],
    );
    const draft: Card = {
      ...fixCardDraft({
        project: project.slug,
        repo: repo.name,
        defaultBranch,
        sha: incident.sha,
        lastGreen,
        failure: incident.failure,
        commits,
        scope,
      }),
      id,
      createdAt: this.now().toISOString(),
    };
    // The fang reads the log and the commits in its brief, as any card does with its last failed CI.
    this.d.db.kvSet(
      ciLogKey(project.slug, id),
      incidentBrief({ defaultBranch, sha: incident.sha, lastGreen, failure: incident.failure, commits }),
    );
    const card = await this.backend.createCard(project, {
      ...draft,
      risk: effectiveRisk(draft, project.slug, this.d.settings.get()),
    });
    this.mainHealth.update(project.slug, repo.name, (s) => ({ ...s, lastGreen, fixCard: card.id }));
    await this.backend
      .comment(project, card, incidentComment({ failure: incident.failure, commits, lastGreen }))
      .catch((e) => this.d.log?.warn(`the red main's log could not be posted on ${card.id}: ${String(e)}`));
  }

  /** The newest of the last commits before `sha` whose CI passed, or null. */
  async lastGreenBefore(
    this: Heart,
    project: Project,
    repo: Repo,
    git: Git,
    sha: string,
  ): Promise<string | null> {
    const read = this.d.backend.refChecks?.bind(this.d.backend);
    if (!read) return null;
    const list = await git.tryRun("rev-list", "-n", "20", `${sha}^`);
    if (!list.ok) return null;
    for (const c of list.out.split("\n").filter((l) => l !== ""))
      if ((await read(project, repo.name, c).catch(() => "none")) === "success") return c;
    return null;
  }

  /** A failure that passed on a re-run is a flaky test: a card of its own, never a red main. */
  async fileFlaky(this: Heart, project: Project, repo: Repo, state: RerunState): Promise<void> {
    try {
      const git = new Git(repo.path);
      const tracked = (await git.tryRun("ls-files")).out.split("\n").filter((f) => f !== "");
      const tests = testFilesIn(state.failure.details, tracked);
      const draft = flakyCardDraft({
        project: project.slug,
        repo: repo.name,
        defaultBranch: await git.defaultBranch(),
        sha: state.sha,
        failure: state.failure,
        tests,
      });
      const all = await this.backend.listCards(project);
      const open = all.filter((c) => c.status !== "done" && c.status !== "cancelled");
      const same = open.find((c) => sameProblem({ title: draft.title, path: tests[0] ?? repo.name }, c));
      if (same) {
        await this.backend
          .comment(
            project,
            same,
            `### Flaky again\n\nCI on main failed at ${state.sha.slice(0, 12)} and passed on a re-run. ${state.failure.summary}`,
          )
          .catch(() => {});
        return;
      }
      const [id = ""] = this.cardIds.assign(
        project.slug,
        all.map((c) => c.id),
        ["FIX-?"],
      );
      const card: Card = { ...draft, id, createdAt: this.now().toISOString() };
      const created = await this.backend.createCard(project, {
        ...card,
        risk: effectiveRisk(card, project.slug, this.d.settings.get()),
      });
      await this.backend
        .comment(
          project,
          created,
          `### Flaky test\n\nCI on main failed at ${state.sha.slice(0, 12)}, then passed when its failed jobs ran again: no incident opened.\n\n<details>\n<summary>Log of the failing CI jobs</summary>\n\n${state.failure.details}\n\n</details>`,
        )
        .catch(() => {});
      this.d.log?.warn(
        `main of ${project.slug}/${repo.name} passed on a re-run: flaky test, filed ${created.id}`,
      );
      this.noteForHead(
        project.slug,
        `CI on main of ${repo.name} failed, then passed on a re-run: the flaky test became ${created.id}.`,
      );
    } catch (e) {
      this.problem(e, `filing the flaky test of ${repo.name}`);
    }
  }

  /**
   * Main is green again: the incident closes. Cards it blocked for CI or a conflict are retried without spending an
   * attempt, and its fix card, if it has not started, is no longer needed. When main is green at the commit it was red
   * at (`greenAt`, no new code commit: its CI passed on a re-run), the failure was never the code's: the fix card is
   * closed whatever its status, its running fang stopped (boros#1449).
   */
  async closeIncident(
    this: Heart,
    project: Project,
    repo: Repo,
    closed: RedState,
    greenAt: string | null = null,
  ): Promise<void> {
    const cards = await this.cards(project).catch(() => [] as Card[]);
    const retried: string[] = [];
    for (const c of cards) {
      if (c.status !== "blocked" || c.repo !== repo.name || c.id === closed.fixCard) continue;
      if (this.recovery.retryFree(project.slug, c.id, MAIN_CAUSES, closed.since)) retried.push(c.id);
    }
    const fix = closed.fixCard ? cards.find((c) => c.id === closed.fixCard) : undefined;
    const noNewCommit = greenAt !== null && greenAt === closed.head;
    if (fix && noNewCommit && fix.status !== "done" && fix.status !== "cancelled") {
      this.recovery.drop(project.slug, fix.id);
      const why = `Main of ${repo.name} is green again at ${greenAt.slice(0, 12)}, the commit it was red at, with no new code commit: its CI passed when it ran again. The failure was not the code's (CI infrastructure or a flaky run), so this fix is no longer needed.`;
      await this.cancelCard(project, fix, why).catch((e) => this.problem(e, `closing ${fix.id}`));
    } else if (
      fix &&
      (fix.status === "ready" || fix.status === "blocked" || fix.status === "awaiting_approval")
    ) {
      this.recovery.drop(project.slug, fix.id);
      await this.setCardStatus(project, fix, "cancelled").catch((e) => this.problem(e, `closing ${fix.id}`));
      await this.backend
        .comment(
          project,
          fix,
          "### Main is green again\n\nThe incident closed before this fix ran to its end: it is no longer needed.",
        )
        .catch(() => {});
    }
    const detail = `Red since ${closed.since}, green again at ${this.now().toISOString()}.${retried.length > 0 ? ` Retried without spending an attempt: ${retried.join(", ")}.` : ""}`;
    this.d.log?.warn(`main of ${project.slug}/${repo.name} is green again: the incident closed. ${detail}`);
    this.digest.recordNote(project.slug, {
      ref: `main-red:${repo.name}:${closed.openedAt}`,
      title: `Main of ${repo.name} was red`,
      detail,
    });
    this.noteForHead(project.slug, `Main of ${repo.name} is green again. ${detail}`);
    this.tickSoon();
  }

  /** Each tick: an incident without its fix card files it; one whose fix failed reverts the culprit merge. */
  async followIncidents(this: Heart, projects: Project[]): Promise<void> {
    for (const { project: slug, repo: name, state } of this.mainHealth.incidents()) {
      const project = projects.find((p) => p.slug === slug);
      const repo = project?.repos.find((r) => r.name === name);
      if (!project || !repo) continue;
      if (!state.fixCard) {
        await this.fileMainFix(project, repo).catch((e) =>
          this.problem(e, `filing the fix for ${name}'s red main`),
        );
        this.notifyIncident(project, repo);
        continue;
      }
      this.notifyIncident(project, repo);
      const fix = this.cachedCard(slug, state.fixCard);
      const failed = fix?.status === "blocked" || fix?.status === "cancelled";
      const key = repoKey(slug, name);
      if (fix && failed && state.revert === null && !this.reverting.has(key)) {
        const work = this.revertCulprit(project, repo, fix)
          .catch((e) => this.problem(e, `reverting the culprit of ${name}'s red main`))
          .finally(() => this.reverting.delete(key));
        this.reverting.set(key, work);
      } else if (fix && state.revert?.state === "approving" && !this.reverting.has(key)) {
        // A revert waiting for the user's approval when the heart restarted waits for it again.
        const work = this.mergeRevert(project, repo, fix)
          .catch((e) => this.problem(e, `merging the revert of ${name}'s red main`))
          .finally(() => this.reverting.delete(key));
        this.reverting.set(key, work);
      }
    }
  }

  /**
   * The fix failed: revert the culprit merge (the first commit since the last green main whose CI failed) in a pull
   * request, which merges once its CI passes and the user approves it.
   */
  async revertCulprit(this: Heart, project: Project, repo: Repo, fix: Card): Promise<void> {
    const incident = this.mainHealth.incident(project.slug, repo.name);
    if (!incident) return;
    const git = new Git(repo.path);
    await git.tryRun("fetch", "origin");
    const commits = await commitsSince(git, incident.lastGreen, incident.head);
    const culprit = await this.culpritOf(project, repo, incident.lastGreen ? commits : []);
    const setRevert = (r: Revert) =>
      this.mainHealth.update(project.slug, repo.name, (s) => ({ ...s, revert: r }));
    const fail = async (r: Revert, why: string) => {
      setRevert({ ...r, state: "failed", why });
      this.d.log?.warn(`main of ${project.slug}/${repo.name}: no revert: ${why}`);
      this.noteForHead(
        project.slug,
        `Main of ${repo.name} is still red: ${fix.id} failed and no revert could fix it (${why}).`,
      );
      await this.backend.comment(project, fix, `### No revert\n\n${why}`).catch(() => {});
    };
    const base: Revert = {
      culprit: culprit?.sha ?? "",
      subject: culprit?.subject ?? "",
      branch: null,
      pr: null,
      state: "opening",
      why: null,
    };
    setRevert(base);
    if (!culprit) return fail(base, "no commit since the last green main is known to revert");
    const defaultBranch = await git.defaultBranch();
    const branch = `fix/${fix.id}-revert-${culprit.sha.slice(0, 7)}`;
    const path = join(this.d.paths.worktrees, project.slug, `${fix.id}-revert`);
    mkdirSync(dirname(path), { recursive: true });
    try {
      const why = await revertBranch(git, path, branch, `origin/${defaultBranch}`, culprit.sha);
      if (why) return await fail(base, why);
      await new Git(path).push(branch);
      const title = `revert: ${culprit.subject}`.slice(0, 120);
      const pr = await this.backend.openPullRequest(
        project,
        fix,
        branch,
        defaultBranch,
        title,
        `Main of ${repo.name} is red since ${incident.since} and the critical fix ${fix.id} failed: this reverts ${culprit.sha.slice(0, 12)} (${culprit.subject}), the first commit since the last green main whose CI failed. It merges once its CI passes and the user approves it.`,
      );
      const checking: Revert = { ...base, branch, pr: pr.number, state: "checking" };
      setRevert(checking);
      await this.backend
        .comment(
          project,
          fix,
          `### Reverting the culprit\n\n${pr.url} reverts ${culprit.sha.slice(0, 12)} ${culprit.subject}; it merges once its CI passes and you approve it.`,
        )
        .catch(() => {});
      const ci = await this.runner.waitForChecks(project, fix, branch);
      if (ci === "failure" || ci === "cancelled")
        return await fail(checking, `CI failed on the revert pull request ${pr.url}`);
      // A revert changes main like any merge: it waits for the user's review and approval (Face ID, ADR 0026).
      setRevert({ ...checking, state: "approving" });
      await this.mergeRevert(project, repo, fix);
    } finally {
      await git.removeWorktree(path).catch(() => {});
    }
  }

  /**
   * Merge a revert whose CI passed, once the user approved it (ADR 0026): the revert waits in the approvals panel as
   * the fix card's high-risk merge. Nothing merges when the incident closed or changed meanwhile.
   */
  async mergeRevert(this: Heart, project: Project, repo: Repo, fix: Card): Promise<void> {
    const revert = this.mainHealth.incident(project.slug, repo.name)?.revert;
    if (revert?.state !== "approving" || revert.pr === null) return;
    const pr = revert.pr;
    if (!(await this.revertApproved(project, repo, fix, pr, revert.subject))) return;
    const key = `${project.slug}/${fix.id}`;
    try {
      await this.mergeLock(() =>
        this.backend.merge(project, fix, pr, `revert: ${revert.subject}`.slice(0, 120)),
      );
    } finally {
      this.runner.merging.delete(key);
    }
    const current = this.cachedCard(project.slug, fix.id) ?? fix;
    // Back to where the failed fix left it: the incident closing cancels it.
    if (current.status === "awaiting_approval") await this.setCardStatus(project, current, "blocked");
    this.mainHealth.update(project.slug, repo.name, (s) => ({
      ...s,
      revert: { ...revert, state: "merged" },
    }));
    this.updater.merged(project);
    this.d.log?.warn(
      `main of ${project.slug}/${repo.name}: reverted ${revert.culprit.slice(0, 12)} in #${pr} after the user approved it`,
    );
    const culpritCard = cardOfSubject(revert.subject);
    const owner = culpritCard ? this.cachedCard(project.slug, culpritCard) : undefined;
    if (owner)
      await this.backend
        .comment(
          project,
          owner,
          `### Reverted\n\nMain went red after this card merged and ${fix.id} could not fix it: pull request #${pr} reverted it.`,
        )
        .catch(() => {});
    // Main moved: read it again at the next tick.
    this.mainCheckedAt.delete(repoKey(project.slug, repo.name));
    this.tickSoon();
  }

  /**
   * Ask the user to review and approve a revert whose CI passed, as a high-risk merge. False when the incident closed
   * or the revert changed meanwhile: the revert is not merged then, and its pull request stays open.
   */
  async revertApproved(
    this: Heart,
    project: Project,
    repo: Repo,
    fix: Card,
    pr: number,
    subject: string,
  ): Promise<boolean> {
    const current = this.cachedCard(project.slug, fix.id) ?? fix;
    // A fix card that runs again (after a restart) keeps its status: the approval waits in the panel all the same.
    if (current.status === "blocked") await this.setCardStatus(project, current, "awaiting_approval");
    this.notify(
      "card.high_risk_approval",
      `${fix.id}: approve the revert of red main`,
      `Main of ${repo.name} is still red: review pull request #${pr} (reverts ${subject}) and approve it to merge.`,
      `/p/${project.slug}/board`,
    );
    let approved = false;
    const done = this.runner.awaitApproval(project.slug, fix.id).then(() => {
      approved = true;
    });
    while (!approved) {
      if (this.mainHealth.incident(project.slug, repo.name)?.revert?.state !== "approving") {
        this.runner.approvals.delete(`${project.slug}/${fix.id}`);
        this.d.log?.warn(
          `main of ${project.slug}/${repo.name}: the revert #${pr} was not approved before the incident closed; left open`,
        );
        return false;
      }
      await Promise.race([done, new Promise((r) => setTimeout(r, this.tickMs))]);
    }
    return true;
  }

  /** The first commit whose CI failed, oldest first; the oldest when none is known to fail. */
  async culpritOf(
    this: Heart,
    project: Project,
    repo: Repo,
    commits: MainCommit[],
  ): Promise<MainCommit | null> {
    const read = this.d.backend.refChecks?.bind(this.d.backend);
    if (read)
      for (const c of commits)
        if ((await read(project, repo.name, c.sha).catch(() => "none")) === "failure") return c;
    return commits[0] ?? null;
  }

  /** Why a card may not start because its repository's main is red, or null. The incident's own fix always may. */
  mainHold(this: Heart, project: string, card: Card): string | null {
    const state = this.mainHealth.get(project, card.repo);
    // Main's CI infrastructure keeps failing (re-runs spent): no card starts, none is a fix (boros#1449).
    if (state.phase === "infra")
      return state.exhausted
        ? `${MAIN_INFRA_HOLD} (${card.repo}) since ${state.since}: ${state.reruns} re-run${state.reruns === 1 ? "" : "s"} failed; cards start again once main's CI passes`
        : null;
    const incident = state.phase === "red" ? state : null;
    if (!incident || incident.fixCard === card.id) return null;
    const fix = incident.fixCard
      ? `its critical fix ${incident.fixCard} runs first`
      : "its critical fix is being filed";
    return `main of ${card.repo} is red since ${incident.since}; ${fix}`;
  }

  /** The incident fix cards of a project (ids), whatever their status. */
  mainFixes(this: Heart, project: string): string[] {
    return this.mainHealth
      .incidents()
      .filter((i) => i.project === project && i.state.fixCard !== null)
      .map((i) => i.state.fixCard as string);
  }

  /**
   * Start each incident's fix as soon as it is Ready, before anything else and whatever the write-scope rules say: no
   * reservation and no shared-file limit holds it, since every card waits on it. Only an eating project starts it
   * here (bite starts it otherwise).
   */
  startMainFixes(this: Heart, projects: Project[], cardsBy: Map<string, Card[]>): void {
    for (const { project: slug, state } of this.mainHealth.incidents()) {
      const project = projects.find((p) => p.slug === slug);
      const card = cardsBy.get(slug)?.find((c) => c.id === state.fixCard);
      if (!project || card?.status !== "ready") continue;
      const key = `${slug}/${card.id}`;
      if (this.running.has(key) || this.editing.has(key) || this.wakeups.holding(slug, card.id, this.now()))
        continue;
      this.launch(project, card, !this.expressBusy());
      this.markStarted(cardsBy, slug, card.id);
    }
  }

  /**
   * For the runner: whether a card's failed CI is main's doing, after reading main again. A suspected failure (its
   * jobs running again) counts too; the incident's own fix never waits for itself.
   */
  async mainRedFor(this: Heart, project: Project, card: Card): Promise<boolean> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo || this.mainFixes(project.slug).includes(card.id)) return false;
    const state = (await this.observeMain(project, repo)) ?? this.mainHealth.get(project.slug, repo.name);
    return mainBlamed(state);
  }

  /** For the runner: whether the card's main was red at its last reading (no new reading); never for its own fix. */
  mainKnownRedFor(this: Heart, project: Project, card: Card): boolean {
    if (this.mainFixes(project.slug).includes(card.id)) return false;
    return mainBlamed(this.mainHealth.get(project.slug, card.repo));
  }

  /** For the runner: resolves once the card's main is green again; meanwhile the card waits on the incident's fix. */
  mainGreenFor(this: Heart, project: Project, card: Card): Promise<void> {
    const key = `${project.slug}/${card.id}`;
    if (!mainBlamed(this.mainHealth.get(project.slug, card.repo))) return Promise.resolve();
    this.mainWaiting.set(key, card.repo);
    const repo = repoKey(project.slug, card.repo);
    return new Promise<void>((resolve) =>
      this.mainWaiters.set(repo, [
        ...(this.mainWaiters.get(repo) ?? []),
        () => {
          this.mainWaiting.delete(key);
          resolve();
        },
      ]),
    );
  }

  /** What running cards wait for before they can end, for the scheduler's reservation cycles (FIX-110). */
  runningWaits(this: Heart): Map<string, string[]> {
    const waits = new Map<string, string[]>();
    for (const p of this.runner.parkedCards()) waits.set(p.card, [...p.waitFor]);
    for (const [key, repo] of this.mainWaiting) {
      const slash = key.indexOf("/");
      const fix = this.mainHealth.incident(key.slice(0, slash), repo)?.fixCard;
      if (fix) waits.set(key.slice(slash + 1), [...(waits.get(key.slice(slash + 1)) ?? []), fix]);
    }
    return waits;
  }
}
