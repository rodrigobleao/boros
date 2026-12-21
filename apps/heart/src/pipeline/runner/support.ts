import {
  type Card,
  type CardStatus,
  closesCardIssue,
  type Decision,
  type EventName,
  type Project,
  type RuntimeId,
  type WriteRequest,
} from "@boros/shared";
import { z } from "zod";
import type { CiHealth } from "../../ci/health";
import type { CardsBackend } from "../../core/backend";
import type { Db } from "../../db/database";
import { assumptionLines } from "../../decisions/format";
import type { DecisionService } from "../../decisions/service";
import type { EventLog } from "../../events/log";
import type { QuotaWindow } from "../../feast/usage";
import type { QuotaWakeups } from "../../feast/wakeups";
import { Git } from "../../git";
import type { DenialTracker } from "../../judge/denials";
import type { Judge } from "../../judge/judge";
import { LESSONS_FILE, lessonsCommit, onlyHeartLessons } from "../../project/lessons";
import type { References } from "../../project/references";
import type { ApprovalNotices } from "../../queue/notices";
import type { MergeQueue } from "../../queue/queue";
import type { Instructions } from "../../sessions/instructions";
import type { SessionManager } from "../../sessions/manager";
import type { BugBlocks, ChewVerdict, FangReport, FollowUp, Lesson } from "../../sessions/protocol";
import type { SettingsStore } from "../../settings/store";
import { BlockCause, type LockfileExec, REMEDY, type RecoveryStore } from "../recovery";
import type { RestartHead } from "./resume";
/**
 * `held`: boros went offline during the run; the card keeps its worktree and session and resumes when online.
 * `dropped`: the user dropped it from an approval batch; it went back to Ready (FIX-57).
 */
export type Outcome =
  | "merged"
  | "awaiting_approval"
  | "blocked"
  | "needs_decision"
  | "cancelled"
  | "held"
  | "dropped";

/** Why a held card's fang was resumed: the connection was lost while it ran (FIX-77). */
export const OFFLINE_REASON =
  "boros lost its internet connection while this card ran; it continues now that the connection is back.";

/** What a held card's fang hears when boros goes offline. */
export const HELD_NOTE =
  "Held: boros is offline. This card keeps its session, its worktree and its branch, and continues by itself when the connection returns.";

/** Thrown to hold a run whose agent session cannot wait in this process for the connection to return. */
export class HeldOffline extends Error {
  constructor() {
    super("held: boros is offline");
  }
}

/**
 * Thrown to park a run whose quota resets more than a day from now (HEART-23): the run ends held, its lease is
 * released and its worktree kept, and the card waits in Ready until its stored wake-up is due.
 */
export class QuotaParked extends Error {
  constructor(readonly wakeAt: string) {
    super(`parked: the quota resets at ${wakeAt}`);
  }
}

/** The heart's view of the connection (FIX-77), as the runner uses it. */
export interface RunnerConnectivity {
  failed(e: unknown): Promise<"offline" | "online" | "other">;
  waitOnline(): Promise<void>;
  hold(project: string, card: string): void;
  release(project: string, card: string): void;
}

/** A reviewer's verdict with the diff it reviewed, or its text when the verdict block cannot be read. */
export type ChewReview =
  | { kind: "verdict"; verdict: ChewVerdict; diff: string }
  | { kind: "unread"; text: string };

/** How the user answered a pending write request: the approval itself, a refusal, or a message in the chat. */
export type WriteDecision = { kind: "approved" } | { kind: "rejected" } | { kind: "reply"; text: string };

export interface PendingWrite {
  request: WriteRequest;
  sessionId: string;
  decide: (decision: WriteDecision) => void;
}

export interface PendingScope {
  id: string;
  project: string;
  card: string;
  paths: string[];
  question: string;
  sessionId: string;
  decide: (decision: WriteDecision) => void;
}

/** A lease's scopes as stored by the heart. */
export const LeaseScopes = z.array(z.object({ repo: z.string(), glob: z.string() }));

/** The write scope a card had before its first widening (kv), so the reviewer sees what lies outside it. */
export const originalScopeKey = (project: string, card: string) => `scope.original:${project}/${card}`;

/** The docs boros added to a card's write scope (BRAIN-6): the reviewer checks them apart from the other widenings. */
export const docScopeKey = (project: string, card: string) => `scope.docs:${project}/${card}`;

/**
 * Which option the judge chose: the one it names exactly, or whose lead (the text before its colon) it names. Null
 * when it names none, which never grants anything.
 */
export function chosenOption(choice: string, options: string[]): string | null {
  const norm = (t: string) =>
    t
      .trim()
      .toLowerCase()
      .replace(/[.\s]+$/, "");
  const lead = (t: string) => norm(t.split(":")[0] ?? t);
  const c = norm(choice);
  return options.find((o) => norm(o) === c) ?? options.find((o) => lead(o) === lead(choice)) ?? null;
}

/** What follows a write request: resume the fang, ask the user first, or cancel the card. */
export type WriteStep =
  | { next: "resume"; message: string; invalid: boolean }
  | { next: "ask"; question: string; context: string }
  | { next: "cancel" };

export const MAX_DIFF = 50_000;
/** The excerpt of a card's last failed CI (kv), for the briefs of its later runs. */
export const ciLogKey = (project: string, card: string) => `ci-log:${project}/${card}`;

/** How a fang's stop is recorded in its chat; a retry reads the reason back from there. */
export const STOPPED = "boros stopped this card: ";

/** A retry waiting for, or in, its run. Kept in the database so it survives a restart of the heart. */
export const Retry = z.object({
  reason: z.string(),
  /** Why the card was blocked. */
  blocked: z.string(),
  /** Whether its branch existed when the retry was requested. */
  found: z.boolean(),
  /** The branch of the earlier work. Records saved before it was kept have none. */
  branch: z.string().optional(),
  /** Why the card stopped, for an automatic retry (ADR 0040): its remedy runs first. */
  cause: BlockCause.optional(),
  /**
   * The user restarted the card from scratch: its next run starts `branch`, a new one, from the default branch. Set
   * back to false once that branch exists, so a later restart continues on it.
   */
  scratch: z.boolean().optional(),
});
export type Retry = z.infer<typeof Retry>;

/** Where a retried card's next run starts: its existing branch, or a new one after closing its pull request. */
export type RetryFrom = "branch" | "scratch";

/** The pull request a card's run opened, so a retry continues on it. */
export const SavedPullRequest = z.object({ branch: z.string(), number: z.number(), url: z.string() });
export type SavedPullRequest = z.infer<typeof SavedPullRequest>;

/** The newest pull request whose head is one of these commits, from the `refs/pull/<n>/head` refs GitHub publishes. */
export async function findPullRequest(git: Git, ...shas: string[]): Promise<number | null> {
  const refs = await git.tryRun("ls-remote", "origin", "refs/pull/*/head");
  if (!refs.ok) return null;
  const numbers = refs.out
    .split("\n")
    .map((line) => /^([0-9a-f]+)\s+refs\/pull\/(\d+)\/head$/.exec(line.trim()))
    .filter((m) => shas.includes(m?.[1] ?? ""))
    .map((m) => Number(m?.[2]));
  return numbers.length > 0 ? Math.max(...numbers) : null;
}

/** Times CI may run on one pull request when it keeps being cancelled. */
export const CI_RUNS = 3;

/**
 * Polls during which CI may still read "none" before boros believes the branch has no CI: a commit's check runs
 * appear a few seconds after its push (with the default poll, two minutes).
 */
export const NO_CHECKS_POLLS = 6;

export interface RunnerDeps {
  db: Db;
  /** The event log the card timeline's phases are appended to (HEART-165): the heart's, so its listeners and clock apply. */
  events: EventLog;
  backend: CardsBackend;
  sessions: SessionManager;
  settings: SettingsStore;
  instructions: Instructions;
  worktreesDir: string;
  references: References;
  preyDir: string;
  /** Project lessons are kept by the heart for the next lessons pull request; no card branch carries them. */
  recordLessons: (project: Project, card: Card, lessons: string[]) => void;
  /** General lessons become a proposal for the boros prey (decision: lessons in two levels). */
  proposeToPrey: (project: Project, card: Card, lessons: Lesson[]) => Promise<void>;
  /** Evidence for the prey: the card merged, with the items its repository had adopted. */
  recordMerge: (project: Project, card: Card, repoPath: string, firstPass: boolean) => void;
  /** The failed CI jobs of a card's branch with their logs; absent, a failed CI says no log can be read. */
  failedJobs?: CardsBackend["failedJobs"];
  /** How long to wait for CI before merging. */
  checksTimeoutMs?: number;
  /** How often to look at CI while waiting (tests shorten it). */
  checksPollMs?: number;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  /** `merged: false`: the card is done without a merge of its own, so the digest does not list it as merged. */
  setCardStatus: (
    project: Project,
    card: Card,
    status: CardStatus,
    options?: { merged?: boolean },
  ) => Promise<void>;
  /** Merges are always one at a time (safety rule, not configurable). */
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  /**
   * The merge queue (FIX-57): every card's merge takes its turn there, tested on top of the default branch and the
   * cards ahead. Absent, merges only take the merge lock, one at a time.
   */
  queue?: MergeQueue;
  /** Approval requests told together, in one notification. Absent, each is notified at once. */
  approvalNotices?: Pick<ApprovalNotices, "add">;
  windowPct: () => number | null;
  /** Show a message from the heart in a session's chat. */
  tell: (project: string, sessionId: string, text: string) => void;
  /**
   * Add paths to a card's write scope (on its issue and in its lease) and post `comment` on the issue; returns the
   * updated card.
   */
  widenScope?: (project: Project, card: Card, paths: string[], comment: string) => Promise<Card>;
  /** Extra wait after a quota window resets, before the card continues. Tests set 0. */
  quotaMarginMs?: number;
  /**
   * Quota pauses kept in the database (HEART-23): a pause survives a restart, and the tick resumes it when due.
   * Absent, a pause waits in this process only, polling every tick interval.
   */
  wakeups?: QuotaWakeups;
  /** The clock quota pauses are compared with (tests inject one). */
  now?: () => Date;
  /** The heart's tick interval: no quota pause holds a timer longer than this. */
  tickMs?: () => number;
  /**
   * A card paused for quota had a turn accepted again: the window has room, so everything else waiting on it may
   * resume. `since` is when the card's pause began.
   */
  quotaRestored?: (runtime: RuntimeId, window: QuotaWindow | null, since: Date) => void;
  /** A card passed its token budget and was given more without asking: the user audits it afterwards. */
  budgetExtended?: (project: Project, card: Card, detail: string) => void;
  /**
   * Problems a fang found outside its card's scope become cards of their own; `blocks` says what a bug reported
   * mid-run stops. Resolves with the ids of the cards that track the findings (new ones and the open cards they
   * repeat).
   */
  followUps?: (
    project: Project,
    card: Card,
    findings: FollowUp[],
    sessionId: string,
    blocks: BugBlocks,
  ) => Promise<string[]>;
  /** A card parked and freed its agent slot: another card may start at once. */
  slotFreed?: () => void;
  /** A card of this project was merged (boros updates itself after its own merges, sooner for a critical fix). */
  merged?: (project: Project, card: Card) => void;
  /**
   * Researches a fang's question and records a provisional decision instead of asking the user (ADR 0025); also
   * records the decisions a fang reports. Absent, every question waits for the user.
   */
  decisions?: Pick<DecisionService, "research" | "recordReported" | "recordJudged" | "assumptions">;
  /**
   * Answers a fang's question before any research: decides it, researches it, denies it, or leaves it to the user
   * when it is irreducible (brain/protocols/judge.md). Absent, questions go straight to research.
   */
  judge?: Pick<Judge, "judge">;
  /**
   * The judge's denials per card: too many switch the card to research, then to a split proposal; too many denied
   * widenings send the next one to the user's tap.
   */
  denials?: Pick<DenialTracker, "record" | "scopeDenials" | "recordScopeDenial">;
  /**
   * Folders where agent runtimes keep one temporary folder per working directory: a card's folder there is removed
   * when the card ends (principle 9).
   */
  agentTempDirs?: string[];
  /**
   * Blocked cards' causes and automatic retries (ADR 0040). Absent, a stop names its cause but nothing is retried.
   */
  recovery?: RecoveryStore;
  /** The conflict protocol a fang follows to resolve a rebase (brain/protocols/conflict.md). */
  conflictProtocol?: () => string;
  /** The CI fix protocol a fang follows on a red pull request (brain/protocols/ci-fix.md). */
  ciFixProtocol?: () => string;
  /** Runs the package manager that regenerates a conflicted lockfile (tests use a fake). */
  lockfileExec?: LockfileExec;
  /**
   * The connection (FIX-77): a run or a turn that fails because boros is offline is held, never blocked. Absent, a
   * lost connection fails it as any error does.
   */
  connectivity?: RunnerConnectivity;
  /**
   * Main's health (FIX-110): a card whose CI fails while its repository's default branch is red is not blamed; it
   * waits for main to be green, then CI runs again on its branch rebased. Absent, a failed CI stops the card.
   */
  mainHealth?: {
    /** Whether main is red (or its failure is being re-run) for this card, read again now. */
    red: (project: Project, card: Card) => Promise<boolean>;
    /** Whether main was red (or re-running its failure) at its last reading, without reading it again. */
    known: (project: Project, card: Card) => boolean;
    /** Resolves once the card's main is green again. */
    green: (project: Project, card: Card) => Promise<void>;
  };
  /**
   * Why CI failed and what the project's CI health says about it (FIX-97): infrastructure failures and systemic ones
   * make the card wait instead of blocking. Absent, CI is judged by its check state alone.
   */
  ciHealth?: CiGate;
}

/** What the runner asks of the project's CI health (FIX-97). */
export type CiGate = Pick<
  CiHealth,
  "inspectCard" | "report" | "paused" | "blocking" | "wait" | "recoveredAt"
>;

/** What a card's fang hears while it waits for a CI incident to close (FIX-97). */
export const CI_INCIDENT_WAIT =
  "CI of this project has an open incident (CI did not run, or the same failure hit several cards): the pull request waits and continues by itself when it closes.";

/** What a card's fang and issue hear when its CI failed because main is red (FIX-110). */
export const MAIN_RED_WAIT =
  "CI failed while the default branch is red: the failure is main's, not this card's. The card is not blocked and no attempt is charged: it waits for main to be green, then CI runs again on its branch rebased.";

/** A card paused for quota: what it waits on, and how to wake it at once. */
export interface QuotaPause {
  project: string;
  runtime: RuntimeId | null;
  window: QuotaWindow;
  wake: () => void;
}

/** A card parked until other cards end: its work is kept on its branch and its agent slot is free meanwhile. */
export interface Parked {
  project: string;
  card: string;
  waitFor: string[];
  /** Resumes the card with the awaited cards that ended blocked (none when all were done or cancelled). */
  wake: (blocked: string[]) => void;
}

/** Which quota pauses to wake: all of a project, or all waiting on one runtime's window. */
export type QuotaPauseMatch = { project: string } | { runtime: RuntimeId; window: QuotaWindow };

/** What to tell a resumed fang about awaited cards that ended blocked ("" when none did). */
export function blockedNote(blocked: string[]): string {
  if (blocked.length === 0) return "";
  return ` ${blocked.join(", ")} ended blocked: the fix may not be in your branch.`;
}

/** Outcomes after which a card's sessions are over: their temporary folders go. */
export const ENDED: ReadonlySet<Outcome> = new Set<Outcome>(["merged", "cancelled", "blocked", "dropped"]);

/** The folder name an agent runtime gives a working directory's temporary folder: every non-alphanumeric is "-". */
export function cwdFolderName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/** What a research session needs to know about the card it answers for. */
export interface ResearchContext {
  risk: Card["risk"];
  brief: string;
  readDirs: string[];
}

/** The ref a card's worktree is based on: the remote's default branch, fetched, or the local one without a remote. */
export async function baseOf(worktree: string): Promise<string> {
  const git = new Git(worktree);
  const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
  if (hasRemote) await git.tryRun("fetch", "origin");
  const defaultBranch = await git.defaultBranch();
  return hasRemote ? `origin/${defaultBranch}` : defaultBranch;
}

/** A fang's own question with its options and recommendation, as the user (or a retry) reads it. */
export function questionText(report: FangReport): string {
  return [
    report.question ?? report.summary,
    ...(report.options ?? []).map((o, i) => `${i + 1}. ${o}`),
    ...(report.recommendation ? [`Recommended: ${report.recommendation}`] : []),
  ].join("\n");
}

/** The irreversible final step of a one-way door: no judge and no research answers it. */
export function onlyTheUser(report: FangReport | null): boolean {
  return (
    (report?.status === "needs_decision" || report?.status === "research_request") &&
    report.irreversible === true &&
    (report.scope ?? []).length === 0
  );
}

export const CONTINUE = (branch: string) =>
  `Your worktree is on the card's existing branch \`${branch}\`, with the work of earlier runs. Review it and continue from it; do not start over. Every file the branch changes must be inside the write scope.`;

export function retryBrief(
  retry: Retry,
  start: { resumed: boolean; scratch: boolean },
  branch: string,
  defaultBranch: string,
): string {
  const where = start.resumed
    ? CONTINUE(branch)
    : start.scratch
      ? `The card was restarted from scratch: its earlier pull request is closed and your worktree starts a new branch \`${branch}\` from \`${defaultBranch}\`.`
      : `The card's earlier branch no longer exists: your worktree starts from \`${defaultBranch}\`.`;
  return [
    start.scratch ? "### Restart of a blocked card from scratch" : "### Retry of a blocked card",
    where,
    `\n**Why it was blocked:** ${retry.blocked}`,
    ...(retry.cause ? [`\n**Cause:** \`${retry.cause}\`. ${REMEDY[retry.cause]}`] : []),
    `\n**Why it is retried:** ${retry.reason}`,
  ].join("\n");
}

/** A run that is not a retry but continues the card's branch: one on the remote, or an interrupted run's. */
export function resumeBrief(branch: string): string {
  return ["### Continuing earlier work", CONTINUE(branch)].join("\n");
}

/**
 * The report of a retry that implements nothing again: a conflict rebased without anything to resolve, or CI that
 * was cancelled. The work on the branch stands as it is.
 */
export function unchangedReport(cause: BlockCause, defaultBranch: string): FangReport {
  return {
    status: "done",
    summary:
      cause === "conflict"
        ? `Rebased on ${defaultBranch} without conflicts left to resolve.`
        : "CI runs again on the unchanged work.",
    decisions: [],
    lessons: [],
    findings: [],
  };
}

/** Where a card's branch stands after a restart; the branch is read from the worktree when not given. */
export async function restartHead(
  worktree: string,
  branch: string | null,
  base: string,
): Promise<RestartHead> {
  const wt = new Git(worktree);
  const baseHead = await wt.tryRun("rev-parse", base);
  return {
    branch: branch ?? (await wt.run("rev-parse", "--abbrev-ref", "HEAD")),
    head: await wt.head(),
    subject: await wt.run("log", "-1", "--format=%s"),
    base,
    baseHead: baseHead.ok ? baseHead.out : "unknown",
  };
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Whether the branch's change of the lessons file is only the lines the heart's own lessons commits added. Judged by
 * content, not history: a fang that merges or rebases on the default branch brings other cards' lessons in, which
 * are not the branch's change.
 */
export async function branchHasOnlyHeartLessons(
  wt: Git,
  cardId: string,
  base: string,
  earlier: string[] = [],
): Promise<boolean> {
  const found = await lessonDiffs(wt, cardId, base);
  // A squashed branch no longer holds the commits: fall back to their diffs from before the squash.
  const heart = found.length > 0 ? found : earlier;
  if (heart.length === 0) return false;
  // A branch that deleted the file holds none of the heart's lines (and its diff removes lines).
  const content = await wt.tryRun("show", `HEAD:${LESSONS_FILE}`);
  return onlyHeartLessons(await wt.fileDiff(base, LESSONS_FILE), heart, content.ok ? content.out : "");
}

/** The diffs of the lessons file made by the heart's own lessons commits on the branch since `base`. */
export async function lessonDiffs(wt: Git, cardId: string, base: string): Promise<string[]> {
  const commits = await wt.commitsWithSubject(base, lessonsCommit(cardId));
  return Promise.all(commits.map((sha) => wt.commitDiff(sha, LESSONS_FILE)));
}

export function prBody(
  project: Project,
  card: Card,
  report: FangReport,
  references: Array<{ github: string; sha: string }>,
  assumptions: Decision[],
): string {
  const lessons = report.lessons.filter((l) => l.scope === "project");
  const closes = closesCardIssue(project, card);
  return [
    ...(closes ? [closes, ""] : []),
    report.summary,
    "",
    "### Decisions",
    report.decisions.map((x) => `- ${x}`).join("\n") || "- none",
    ...(assumptions.length > 0
      ? [
          "",
          "### Assumptions (decision ledger: accept or swap with `boros decisions`)",
          ...assumptionLines(assumptions),
        ]
      : []),
    ...(lessons.length > 0
      ? ["", "### Lessons (for the next lessons pull request)", ...lessons.map((l) => `- ${l.text}`)]
      : []),
    ...(references.length > 0
      ? ["", "### Ported from", ...references.map((r) => `- ${r.github}@${r.sha.slice(0, 12)}`)]
      : []),
  ].join("\n");
}

/** A message to an agent followed by the related cards' state, when there is any. */
export function withFacts(message: string, facts: string): string {
  return facts ? `${message}\n\n${facts}` : message;
}
