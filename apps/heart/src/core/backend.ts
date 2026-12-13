import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Card,
  type CardStatus,
  issueCardId,
  issueNumberOf,
  type Project,
  type RepoRef,
} from "@boros/shared";
import { type CiInspection, inspectionFrom } from "../ci/classify";
import { GitHubUnavailableError, isNetworkError } from "../connectivity/connectivity";
import type { ReadOptions } from "../github/cards";
import type { FailedJob } from "../github/ci-log";
import type { GitHub, PullRequestReview } from "../github/github";
import type { MigrationStore } from "../github/migration-store";
import { type CardChanges, type CardStoreHooks, GitHubCards } from "../github/native";
import { assertRemoteWrite } from "../safety/gate";
import { readSpec } from "../specs/reader";
import type { SpecSource } from "../specs/source";

export type { CardChanges } from "../github/native";

export type CheckState = "success" | "pending" | "failure" | "cancelled" | "none";

/** One check run (a CI job) on a commit, as the latest run of each job reports it. `conclusion` is null while it runs. */
export interface CheckRun {
  id: number;
  name: string;
  sha: string;
  conclusion: string | null;
  /** When the job started and finished, as GitHub reports it; absent or null when it did not say. */
  startedAt?: string | null;
  completedAt?: string | null;
}
/** `closed` is closed without a merge. */
export type PullRequestState = "open" | "closed" | "merged";

/** Where cards, pull requests and merges live. GitHub in production; in memory for tests and demos. */
export interface CardsBackend {
  listCards(project: Project): Promise<Card[]>;
  /**
   * Whether a project's cards may have changed since `etags`: conditional requests on the issues (a 304 costs no
   * rate limit) plus a fingerprint of board moves and deleted issues. Absent: every reconcile lists.
   */
  changes?(project: Project, etags: Record<string, string>): Promise<CardChanges>;
  /** Keep the progress of card storage migrations in `store`, so a restart continues them (FIX-48). */
  keepMigrations?(store: MigrationStore, now: () => Date): void;
  /** Run an unfinished migration of the project again, if it is due; returns before the cards are moved. */
  resumeMigration?(project: Project): Promise<void>;
  createCard(project: Project, card: Card): Promise<Card>;
  setStatus(project: Project, card: Card, status: CardStatus): Promise<void>;
  /** Rewrite a card's issue (title, body, board fields, milestone, dependencies) from the card. */
  updateCard(project: Project, card: Card): Promise<void>;
  comment(project: Project, card: Card, body: string): Promise<void>;
  /** Comment on one of the card's pull requests. */
  commentPullRequest(project: Project, card: Card, pr: number, body: string): Promise<void>;
  /** One review on one of the card's pull requests, with comments anchored to lines of the change (HEART-103). */
  reviewPullRequest(project: Project, card: Card, pr: number, review: PullRequestReview): Promise<void>;
  openPullRequest(
    project: Project,
    card: Card,
    branch: string,
    base: string,
    title: string,
    body: string,
  ): Promise<{ number: number; url: string }>;
  pullRequestState(project: Project, card: Card, pr: number): Promise<PullRequestState>;
  /** Open a closed, unmerged pull request again. False when GitHub refuses (e.g. its branch was recreated). */
  reopenPullRequest(project: Project, card: Card, pr: number): Promise<boolean>;
  /** CI on a branch's latest commit. `cancelled`: a check was cancelled, often before it ran (no runner). */
  checks(project: Project, card: Card, branch: string): Promise<CheckState>;
  /**
   * The failed CI jobs of a branch's latest commit, with their raw logs. Absent: no log can be read. A read only:
   * wrappers that cache writes need not forward it.
   */
  failedJobs?(project: Project, card: Card, branch: string): Promise<FailedJob[]>;
  /** Run the branch's failed and cancelled CI jobs again: jobs that never started as well as cancelled ones. */
  rerunChecks(project: Project, card: Card, branch: string): Promise<void>;
  /** Each job of CI on a branch's latest commit; null when the backend cannot tell jobs apart. */
  checkRuns(project: Project, card: Card, branch: string): Promise<CheckRun[] | null>;
  /** The log of one check run ("" when it has none). */
  checkLog(project: Project, card: Card, runId: number): Promise<string>;
  /** Run these check runs (jobs) again on the same commit. */
  rerunCheckRuns(project: Project, card: Card, runIds: number[]): Promise<void>;
  /**
   * CI on a ref (a branch or a commit) of one of the project's repositories, by repository name: how boros watches
   * main (FIX-110). Absent: main is never watched. A read only: wrappers that cache writes need not forward it.
   */
  refChecks?(project: Project, repo: string, ref: string): Promise<CheckState>;
  /** The failed CI jobs of a repository's ref, with their raw logs (see failedJobs). */
  refFailedJobs?(project: Project, repo: string, ref: string): Promise<FailedJob[]>;
  /** Run the failed jobs of a repository's ref again: a failure that passes then is a flaky test (FIX-110). */
  rerunFailedJobs?(project: Project, repo: string, ref: string): Promise<void>;
  /**
   * What GitHub Actions records about a ref's CI (jobs, their steps and annotations), for the CI classifier (FIX-97).
   * Absent: CI is judged by its check state alone. Read through the raw backend: no card is written.
   */
  inspectCi?(repo: RepoRef, ref: string): Promise<CiInspection | null>;
  merge(project: Project, card: Card, pr: number, title: string): Promise<void>;
  /** Close the open pull requests of a card's branch, with a comment. Returns their numbers; branches are kept. */
  closePullRequests(project: Project, card: Card, comment: string): Promise<number[]>;
}

/** A branch of this card: `<type>/<number>-<slug>` for an issue card (ADR 0035), `<type>/<ID>-<slug>` for an old id. */
export function isCardBranch(branch: string, cardId: string): boolean {
  const key = String(issueNumberOf(cardId) ?? cardId).replace(/[^A-Za-z0-9-]/g, "");
  return new RegExp(`^[^/]+/${key}-`).test(branch);
}

function repoOf(project: Project, card: Card): string {
  const repo = project.repos.find((r) => r.name === card.repo);
  if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
  return repo.github;
}

function repoNamed(project: Project, name: string): string {
  const repo = project.repos.find((r) => r.name === name);
  if (!repo) throw new Error(`project ${project.slug} has no repo "${name}"`);
  return repo.github;
}

const GRAPHQL_SERVER_ERROR = /something went wrong while executing your query/i;

/** Whether GitHub failed a request on its side. A lost connection is not one, although Octokit gives it status 500. */
function isServerError(e: unknown): boolean {
  if (!(e instanceof Error) || isNetworkError(e)) return false;
  const status = "status" in e ? e.status : undefined;
  return (typeof status === "number" && status >= 500) || GRAPHQL_SERVER_ERROR.test(e.message);
}

/**
 * Run a GitHub call, naming a server error as a GitHub outage, as the card writes of GitHubCards do (FIX-171,
 * FIX-173): boros then holds and queues instead of failing.
 */
async function onGitHub<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw isServerError(e) ? new GitHubUnavailableError(e) : e;
  }
}

/**
 * Reads a spec folder as merged on `origin/main` of each repository's clone (ADR 0036): the folder is exported with
 * `git archive` into a temporary directory, read, and removed. Null when the clone, the ref or the folder is missing.
 */
function originMainSpecs(pathOf: (repo: string) => string | null): SpecSource {
  return (repo, dir) => {
    const clone = pathOf(repo);
    if (clone === null) return null;
    let tmp: string | null = null;
    try {
      tmp = mkdtempSync(join(tmpdir(), "boros-specs-"));
      const tar = execFileSync("git", ["-C", clone, "archive", "origin/main", "--", dir], {
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      execFileSync("tar", ["-x", "-C", tmp], { input: tar, stdio: ["pipe", "ignore", "ignore"] });
      return readSpec(tmp, dir);
    } catch {
      return null;
    } finally {
      if (tmp !== null) rmSync(tmp, { recursive: true, force: true });
    }
  };
}

export class GitHubBackend implements CardsBackend {
  private store: { gh: GitHub; cards: GitHubCards } | null = null;
  private migrations: { store: MigrationStore; now: () => Date } | null = null;
  /** Clone path of each repository name, from the projects the backend was asked about. */
  private readonly clones = new Map<string, string>();

  /**
   * `hooks` tell the heart about a missing token scope and a finished label migration (ADR 0037). `read.issueIds`
   * lists cards under their issue reference, old ids as aliases (HEART-140); off by default.
   */
  constructor(
    private readonly gh: () => Promise<GitHub>,
    private readonly hooks: CardStoreHooks = {},
    private readonly read: ReadOptions = {},
  ) {}

  private async cards(): Promise<GitHubCards> {
    const gh = await this.gh();
    if (this.store?.gh !== gh) {
      const kept = this.migrations;
      const cards = new GitHubCards(
        gh.issues,
        this.hooks,
        kept ? () => kept.now().getTime() : undefined,
        kept?.store,
        { specs: originMainSpecs((repo) => this.clones.get(repo) ?? null), ...this.read },
      );
      this.store = { gh, cards };
    }
    return this.store.cards;
  }

  /** Called once, before the first card operation. */
  keepMigrations(store: MigrationStore, now: () => Date): void {
    this.migrations = { store, now };
  }

  async resumeMigration(project: Project): Promise<void> {
    await (await this.cards()).resumeMigration(project);
  }

  private remember(project: Project): void {
    for (const r of project.repos) this.clones.set(r.name, r.path);
  }

  async listCards(project: Project): Promise<Card[]> {
    this.remember(project);
    return onGitHub(async () => (await this.cards()).listCards(project));
  }

  async changes(project: Project, etags: Record<string, string>): Promise<CardChanges> {
    this.remember(project);
    return (await this.cards()).changes(project, etags);
  }

  async createCard(project: Project, card: Card): Promise<Card> {
    assertRemoteWrite("createCard", project.slug);
    this.remember(project);
    return (await this.cards()).createCard(project, card);
  }

  async setStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    this.remember(project);
    await (await this.cards()).setStatus(project, card, status);
  }

  async updateCard(project: Project, card: Card): Promise<void> {
    assertRemoteWrite("updateCard", project.slug);
    this.remember(project);
    await (await this.cards()).updateCard(project, card);
  }

  async comment(project: Project, card: Card, body: string): Promise<void> {
    assertRemoteWrite("comment", project.slug);
    const issue = card.issue;
    if (!issue) return;
    await onGitHub(async () => (await this.gh()).comment(repoOf(project, card), issue.number, body));
  }

  async commentPullRequest(project: Project, card: Card, pr: number, body: string): Promise<void> {
    assertRemoteWrite("commentPullRequest", project.slug);
    // A pull request is an issue to GitHub's comment API.
    await (await this.gh()).comment(repoOf(project, card), pr, body);
  }

  async reviewPullRequest(
    project: Project,
    card: Card,
    pr: number,
    review: PullRequestReview,
  ): Promise<void> {
    assertRemoteWrite("reviewPullRequest", project.slug);
    await (await this.gh()).reviewPullRequest(repoOf(project, card), pr, review);
  }

  async openPullRequest(
    project: Project,
    card: Card,
    branch: string,
    base: string,
    title: string,
    body: string,
  ) {
    assertRemoteWrite("openPullRequest", project.slug);
    return (await this.gh()).openPullRequest(repoOf(project, card), branch, base, title, body);
  }

  async pullRequestState(project: Project, card: Card, pr: number): Promise<PullRequestState> {
    return (await this.gh()).pullRequestState(repoOf(project, card), pr);
  }

  async reopenPullRequest(project: Project, card: Card, pr: number): Promise<boolean> {
    assertRemoteWrite("reopenPullRequest", project.slug);
    return (await this.gh()).reopenPullRequest(repoOf(project, card), pr);
  }

  async checks(project: Project, card: Card, branch: string): Promise<CheckState> {
    return (await this.gh()).checks(repoOf(project, card), branch);
  }

  async failedJobs(project: Project, card: Card, branch: string): Promise<FailedJob[]> {
    return (await this.gh()).failedJobs(repoOf(project, card), branch);
  }

  async rerunChecks(project: Project, card: Card, branch: string): Promise<void> {
    assertRemoteWrite("rerunChecks", project.slug);
    await (await this.gh()).rerunUnsuccessful(repoOf(project, card), branch);
  }

  async inspectCi(repo: RepoRef, ref: string): Promise<CiInspection | null> {
    return inspectionFrom(await (await this.gh()).ciPayloads(repo.github, ref));
  }

  async checkRuns(project: Project, card: Card, branch: string): Promise<CheckRun[]> {
    return (await this.gh()).checkRuns(repoOf(project, card), branch);
  }

  async checkLog(project: Project, card: Card, runId: number): Promise<string> {
    return (await this.gh()).jobLog(repoOf(project, card), runId);
  }

  async rerunCheckRuns(project: Project, card: Card, runIds: number[]): Promise<void> {
    assertRemoteWrite("rerunCheckRuns", project.slug);
    const gh = await this.gh();
    for (const id of runIds) await gh.rerunJob(repoOf(project, card), id);
  }

  async refChecks(project: Project, repo: string, ref: string): Promise<CheckState> {
    return (await this.gh()).checks(repoNamed(project, repo), ref);
  }

  async refFailedJobs(project: Project, repo: string, ref: string): Promise<FailedJob[]> {
    return (await this.gh()).failedJobs(repoNamed(project, repo), ref);
  }

  async rerunFailedJobs(project: Project, repo: string, ref: string): Promise<void> {
    assertRemoteWrite("rerunFailedJobs", project.slug);
    await (await this.gh()).rerunFailed(repoNamed(project, repo), ref);
  }

  async merge(project: Project, card: Card, pr: number, title: string): Promise<void> {
    assertRemoteWrite("merge", project.slug);
    await (await this.gh()).squashMerge(repoOf(project, card), pr, title);
  }

  async closePullRequests(project: Project, card: Card, comment: string): Promise<number[]> {
    assertRemoteWrite("closePullRequests", project.slug);
    return (await this.gh()).closePullRequests(
      repoOf(project, card),
      (b) => isCardBranch(b, card.id),
      comment,
    );
  }
}

/** In-memory backend: used by the test suite and the offline demo. */
export class MemoryBackend implements CardsBackend {
  cards = new Map<string, Card>();
  prs: Array<{
    card: string;
    branch: string;
    number: number;
    merged: boolean;
    closed?: boolean;
    /** Set by a test: GitHub would refuse to open it again. */
    reopenRefused?: boolean;
  }> = [];
  comments: Array<{ card: string; body: string }> = [];
  /** Comments and reviews on pull requests; a review also keeps its line comments. */
  prComments: Array<{ card: string; pr: number; body: string; comments?: PullRequestReview["comments"] }> =
    [];
  /** CI states returned one per call, then `none`; branches whose CI was run again. */
  checkStates: CheckState[] = [];
  reruns: string[] = [];
  /** Jobs returned one list per call; none left: the backend cannot tell jobs apart (null). */
  jobRuns: CheckRun[][] = [];
  /** Logs of check runs by id; check runs run again, by id. */
  logs = new Map<number, string>();
  rerunRuns: number[] = [];
  /** What reading the failed jobs gives: their logs, or the error the read fails with. */
  failedJobLogs: FailedJob[] | Error = [];
  /** What GitHub would record about a ref's CI, by ref (a branch or a sha); absent refs have none. */
  ciRecords = new Map<string, CiInspection>();

  private key(project: string, id: string) {
    return `${project}/${id}`;
  }

  async listCards(project: Project): Promise<Card[]> {
    return [...this.cards.values()].filter((c) => c.project === project.slug);
  }

  /**
   * Whether a card created with `issueIdentity` becomes its issue, `<repo>#<number>`, as on GitHub (boros#850). Off by
   * default: most tests name new cards by the id the heart passes.
   */
  issueIds = false;

  async createCard(_project: Project, card: Card): Promise<Card> {
    assertRemoteWrite("createCard", card.project);
    const { issueIdentity, ...rest } = card;
    const number = this.cards.size + 1;
    const id = issueIdentity && this.issueIds ? issueCardId(card.repo, number) : card.id;
    const withIssue = { ...rest, id, issue: { number, url: `memory://${id}` } };
    this.cards.set(this.key(card.project, id), withIssue);
    return withIssue;
  }

  async setStatus(_project: Project, card: Card, status: CardStatus): Promise<void> {
    const k = this.key(card.project, card.id);
    const current = this.cards.get(k) ?? card;
    this.cards.set(k, { ...current, status });
  }

  async updateCard(_project: Project, card: Card): Promise<void> {
    assertRemoteWrite("updateCard", card.project);
    const k = this.key(card.project, card.id);
    const current = this.cards.get(k);
    if (!current) throw new Error(`no card ${card.id}`);
    this.cards.set(k, { ...card, issue: current.issue });
  }

  async comment(_project: Project, card: Card, body: string): Promise<void> {
    assertRemoteWrite("comment", card.project);
    this.comments.push({ card: card.id, body });
  }

  async commentPullRequest(_project: Project, card: Card, pr: number, body: string): Promise<void> {
    assertRemoteWrite("commentPullRequest", card.project);
    this.prComments.push({ card: card.id, pr, body });
  }

  async reviewPullRequest(
    _project: Project,
    card: Card,
    pr: number,
    review: PullRequestReview,
  ): Promise<void> {
    assertRemoteWrite("reviewPullRequest", card.project);
    this.prComments.push({ card: card.id, pr, body: review.body, comments: review.comments });
  }

  async openPullRequest(_project: Project, card: Card, branch: string) {
    assertRemoteWrite("openPullRequest", card.project);
    const number = this.prs.length + 1;
    this.prs.push({ card: card.id, branch, number, merged: false });
    return { number, url: `memory://pr/${number}` };
  }

  async pullRequestState(_project: Project, _card: Card, pr: number): Promise<PullRequestState> {
    const p = this.prs.find((x) => x.number === pr);
    if (!p) throw new Error(`no pull request #${pr}`);
    if (p.merged) return "merged";
    return p.closed ? "closed" : "open";
  }

  async reopenPullRequest(_project: Project, _card: Card, pr: number): Promise<boolean> {
    assertRemoteWrite("reopenPullRequest", null);
    const p = this.prs.find((x) => x.number === pr);
    if (!p || p.merged || p.reopenRefused) return false;
    p.closed = false;
    return true;
  }

  async checks(): Promise<CheckState> {
    return this.checkStates.shift() ?? "none";
  }

  async failedJobs(): Promise<FailedJob[]> {
    if (this.failedJobLogs instanceof Error) throw this.failedJobLogs;
    return this.failedJobLogs;
  }

  async rerunChecks(_project: Project, _card: Card, branch: string): Promise<void> {
    assertRemoteWrite("rerunChecks", null);
    this.reruns.push(branch);
  }

  async checkRuns(_project: Project, _card: Card, _branch: string): Promise<CheckRun[] | null> {
    return this.jobRuns.shift() ?? null;
  }

  async checkLog(_project: Project, _card: Card, runId: number): Promise<string> {
    return this.logs.get(runId) ?? "";
  }

  async rerunCheckRuns(_project: Project, _card: Card, runIds: number[]): Promise<void> {
    assertRemoteWrite("rerunCheckRuns", null);
    this.rerunRuns.push(...runIds);
  }

  /** CI on a repository's ref (main's health): `none` unless a test sets it. */
  refCheck: (repo: string, ref: string) => CheckState = () => "none";
  /** The failed jobs of a repository's ref, and the refs whose failed jobs ran again. */
  refFailedJobLogs: FailedJob[] = [];
  refReruns: string[] = [];

  async refChecks(_project: Project, repo: string, ref: string): Promise<CheckState> {
    return this.refCheck(repo, ref);
  }

  async refFailedJobs(): Promise<FailedJob[]> {
    return this.refFailedJobLogs;
  }

  async rerunFailedJobs(_project: Project, repo: string, ref: string): Promise<void> {
    assertRemoteWrite("rerunFailedJobs", null);
    this.refReruns.push(`${repo}@${ref}`);
  }

  async inspectCi(_repo: RepoRef, ref: string): Promise<CiInspection | null> {
    return this.ciRecords.get(ref) ?? null;
  }

  async merge(_project: Project, _card: Card, pr: number): Promise<void> {
    assertRemoteWrite("merge", null);
    const p = this.prs.find((x) => x.number === pr);
    // As GitHub does.
    if (p?.closed) throw new Error("Pull Request is not mergeable");
    if (p) p.merged = true;
  }

  async closePullRequests(_project: Project, card: Card): Promise<number[]> {
    assertRemoteWrite("closePullRequests", card.project);
    const open = this.prs.filter((p) => !p.merged && !p.closed && isCardBranch(p.branch, card.id));
    for (const p of open) p.closed = true;
    return open.map((p) => p.number);
  }
}
