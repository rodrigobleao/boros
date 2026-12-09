import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  branchName,
  type Card,
  type CardStatus,
  type Decision,
  type EventName,
  fileSafeCardRef,
  type Project,
  type RuntimeId,
  resolveCardRef,
  type WriteRequest,
} from "@boros/shared";
import { z } from "zod";
import type { CardsBackend } from "../core/backend";
import type { Db } from "../db/database";
import { assumptionLines, deniedMessage, judgedMessage, splitMessage } from "../decisions/format";
import type { DecisionService } from "../decisions/service";
import type { QuotaWindow } from "../feast/usage";
import { Git } from "../git";
import { type CiFailure, ciBrief, ciComment, readCiFailure } from "../github/ci-log";
import { type DenialTracker, SCOPE_DENIALS } from "../judge/denials";
import type { Judge, JudgeQuestion } from "../judge/judge";
import { cardBrief, type RelatedCard, relatedCardIds, relatedCardsBrief } from "../project/brief";
import { LESSONS_FILE, lessonsCommit, onlyHeartLessons } from "../project/lessons";
import type { References } from "../project/references";
import { effectiveRisk, needsApproval } from "../scheduler/risk";
import { parseScope, type Scope } from "../scheduler/scope";
import type { Unavailable } from "../sessions/availability";
import type { Instructions } from "../sessions/instructions";
import type { FailOver, SessionManager, StartSession, TurnResult } from "../sessions/manager";
import {
  type BugBlocks,
  type ChewVerdict,
  type FangReport,
  Finding,
  type FollowUp,
  findingText,
  type Lesson,
  parseDuplicates,
  parseFangReport,
  parseVerdict,
  parseVerification,
  type ReviewFinding,
  type Verification,
} from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";
import { closesIssue, mergeGreps, pullRequestTitle, worktreeName } from "./pull-request";
import {
  abortRebase,
  BlockCause,
  cardStart,
  findCardBranch,
  finishRebase,
  type LockfileExec,
  REMEDY,
  type RecoveryPlan,
  type RecoveryStore,
  rebaseOnto,
  regenerateLockfiles,
  stopComment,
  unusedBranch,
} from "./recovery";
import { confirmed, findingWithEvidence, followUpsOf, reviewComment, triage, verifierList } from "./review";
import { sameFamilyComment, switchedComment, switchedNote } from "./runner/failover";
import {
  CRASH_REASON,
  chewRestartMessage,
  DRAIN_REASON,
  fangRestartMessage,
  freshAfterRestartMessage,
  freshSessionNote,
  type RestartHead,
  ResumableSessions,
} from "./runner/resume";
import {
  classifyWidening,
  isFree,
  protectedPatterns,
  type RunningScope,
  type WideningPath,
  wideningReason,
} from "./scope-widening";
import { applyWrite, type PreparedWrite, prepareWrite, scopeMatcher } from "./write-request";

/** `held`: boros went offline during the run; the card keeps its worktree and session and resumes when online. */
export type Outcome = "merged" | "awaiting_approval" | "blocked" | "needs_decision" | "cancelled" | "held";

/** Why a held card's fang was resumed: the connection was lost while it ran (FIX-77). */
export const OFFLINE_REASON =
  "boros lost its internet connection while this card ran; it continues now that the connection is back.";

/** What a held card's fang hears when boros goes offline. */
export const HELD_NOTE =
  "Held: boros is offline. This card keeps its session, its worktree and its branch, and continues by itself when the connection returns.";

/** Thrown to hold a run whose agent session cannot wait in this process for the connection to return. */
class HeldOffline extends Error {
  constructor() {
    super("held: boros is offline");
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
type ChewReview = { kind: "verdict"; verdict: ChewVerdict; diff: string } | { kind: "unread"; text: string };

/** How the user answered a pending write request: the approval itself, a refusal, or a message in the chat. */
type WriteDecision = { kind: "approved" } | { kind: "rejected" } | { kind: "reply"; text: string };

interface PendingWrite {
  request: WriteRequest;
  sessionId: string;
  decide: (decision: WriteDecision) => void;
}

interface PendingScope {
  id: string;
  project: string;
  card: string;
  paths: string[];
  question: string;
  sessionId: string;
  decide: (decision: WriteDecision) => void;
}

/** A lease's scopes as stored by the heart. */
const LeaseScopes = z.array(z.object({ repo: z.string(), glob: z.string() }));

/** The write scope a card had before its first widening (kv), so the reviewer sees what lies outside it. */
const originalScopeKey = (project: string, card: string) => `scope.original:${project}/${card}`;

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
type WriteStep =
  | { next: "resume"; message: string; invalid: boolean }
  | { next: "ask"; question: string; context: string }
  | { next: "cancel" };

const MAX_DIFF = 50_000;
/** The excerpt of a card's last failed CI (kv), for the briefs of its later runs. */
const ciLogKey = (project: string, card: string) => `ci-log:${project}/${card}`;

/** How a fang's stop is recorded in its chat; a retry reads the reason back from there. */
const STOPPED = "boros stopped this card: ";

/** A retry waiting for, or in, its run. Kept in the database so it survives a restart of the heart. */
const Retry = z.object({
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
type Retry = z.infer<typeof Retry>;

/** Where a retried card's next run starts: its existing branch, or a new one after closing its pull request. */
export type RetryFrom = "branch" | "scratch";

/** The pull request a card's run opened, so a retry continues on it. */
const SavedPullRequest = z.object({ branch: z.string(), number: z.number(), url: z.string() });
type SavedPullRequest = z.infer<typeof SavedPullRequest>;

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
const CI_RUNS = 3;

export interface RunnerDeps {
  db: Db;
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
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  /** Merges are always one at a time (safety rule, not configurable). */
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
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
   * A card paused for quota had a turn accepted again: the window has room, so everything else waiting on it may
   * resume. `since` is when the card's pause began.
   */
  quotaRestored?: (runtime: RuntimeId, window: QuotaWindow, since: Date) => void;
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
  /** A card of this project was merged (boros updates itself after its own merges). */
  merged?: (project: Project) => void;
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
  /** Runs the package manager that regenerates a conflicted lockfile (tests use a fake). */
  lockfileExec?: LockfileExec;
  /**
   * The connection (FIX-77): a run or a turn that fails because boros is offline is held, never blocked. Absent, a
   * lost connection fails it as any error does.
   */
  connectivity?: RunnerConnectivity;
}

/** A card paused for quota: what it waits on, and how to wake it at once. */
interface QuotaPause {
  project: string;
  runtime: RuntimeId | null;
  window: QuotaWindow;
  wake: () => void;
}

/** A card parked until other cards end: its work is kept on its branch and its agent slot is free meanwhile. */
interface Parked {
  project: string;
  card: string;
  waitFor: string[];
  /** Resumes the card with the awaited cards that ended blocked (none when all were done or cancelled). */
  wake: (blocked: string[]) => void;
}

/** Which quota pauses to wake: all of a project, or all waiting on one runtime's window. */
export type QuotaPauseMatch = { project: string } | { runtime: RuntimeId; window: QuotaWindow };

/** What to tell a resumed fang about awaited cards that ended blocked ("" when none did). */
function blockedNote(blocked: string[]): string {
  if (blocked.length === 0) return "";
  return ` ${blocked.join(", ")} ended blocked: the fix may not be in your branch.`;
}

/** Outcomes after which a card's sessions are over: their temporary folders go. */
const ENDED: ReadonlySet<Outcome> = new Set<Outcome>(["merged", "cancelled", "blocked"]);

/** The folder name an agent runtime gives a working directory's temporary folder: every non-alphanumeric is "-". */
export function cwdFolderName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/** What a research session needs to know about the card it answers for. */
interface ResearchContext {
  risk: Card["risk"];
  brief: string;
  readDirs: string[];
}

/**
 * Runs one card end to end: worktree → fang (implement) → scope check → PR → chew (review) → merge or
 * approval. Escalations pause the card and wait for the user's answer in the fang tab.
 */
export class CardRunner {
  private replyWaiters = new Map<string, (text: string) => void>();
  private approvals = new Map<string, () => void>();
  /** Cards the user approved whose merge has not ended yet (project/card). */
  private merging = new Set<string>();
  private writes = new Map<string, PendingWrite>();
  /** Fang sessions that had to ask the user (not a first-pass card). */
  private escalated = new Set<string>();
  /** Blocked reports the heart wrote itself (not the fang), with the cause each one stops the card for. */
  private heartStops = new WeakMap<FangReport, BlockCause>();
  /** Cards running now (project/card): their latest version, their fang and, once cancelled, why. */
  private active = new Map<
    string,
    {
      card: Card;
      fang: string | null;
      cancelled: string | null;
      research: ResearchContext | null;
      /** The token budget this run was extended to, once it passed the card's own. */
      extendedTo: number | null;
      /** Whether its fang is in a conversation, where a turn boundary may park it. */
      conversing: boolean;
      /** Cards a critical fix asked this one to yield its slot to, at its next turn boundary. */
      pauseFor: string[] | null;
    }
  >();
  /** The question each waiting fang asked the user (session id -> question). */
  private questions = new Map<string, string>();
  /** Fangs waiting for the user to widen their card's write scope (request id -> pending request). */
  private scopes = new Map<string, PendingScope>();
  /** Cards paused until their runtime's quota resets (project/card -> what they wait on, wake them early). */
  private pauses = new Map<string, QuotaPause>();
  /** Runs that ended held because boros went offline (project/card): their worktree and sessions stay. */
  private heldRuns = new Set<string>();
  /** Cards parked until other cards end (project/card -> what they wait for). Their agent slots are free. */
  private parked = new Map<string, Parked>();
  /** The fang and reviewer sessions of running cards, kept so the next run resumes them after a restart. */
  private readonly resumable: ResumableSessions;
  /** Why the running card's run continues a restarted one (project/card -> reason), for its resumed reviewer. */
  private restarts = new Map<string, string>();
  /**
   * Fang sessions resumed after a restart (session id -> how to start them fresh instead): used once, if the runtime
   * refuses the resume.
   */
  private freshStarts = new Map<string, () => Promise<string>>();

  constructor(private readonly d: RunnerDeps) {
    this.resumable = new ResumableSessions(d.db);
  }

  /** The fang session of a running card, if it has one. */
  fangOf(project: string, cardId: string): string | null {
    return this.active.get(`${project}/${cardId}`)?.fang ?? null;
  }

  /** What a waiting fang asked the user, or null if it is not waiting for an answer. */
  question(sessionId: string): string | null {
    const scope = [...this.scopes.values()].find((p) => p.sessionId === sessionId);
    if (scope) return `Waiting for your tap to widen the write scope with ${scope.paths.join(", ")}`;
    const write = [...this.writes.values()].find((p) => p.sessionId === sessionId);
    if (write)
      return `Waiting for your approval to write ${write.request.files.map((f) => f.path).join(", ")} (${write.request.label})`;
    return this.questions.get(sessionId) ?? null;
  }

  /**
   * Stop a running card: whatever it waits for (an answer, a write approval, a merge approval) is released, the
   * running turn is interrupted, and the card ends as cancelled at its next step. Returns false if it is not running.
   */
  cancel(project: string, cardId: string, reason: string): boolean {
    const key = `${project}/${cardId}`;
    const entry = this.active.get(key);
    if (!entry) return false;
    entry.cancelled = reason;
    entry.pauseFor = null;
    this.pauses.get(key)?.wake();
    this.wakeParked(key);
    if (entry.fang) {
      const write = [...this.writes.values()].find((p) => p.sessionId === entry.fang);
      if (write) this.decideWrite(write.request.id, { kind: "reply", text: "cancel" });
      const scope = [...this.scopes.values()].find((p) => p.sessionId === entry.fang);
      if (scope) this.decideScope(scope.id, { kind: "reply", text: "cancel" });
      this.replyWaiters.get(entry.fang)?.("cancel");
      this.replyWaiters.delete(entry.fang);
      void this.d.sessions.interrupt(entry.fang).catch(() => {});
    }
    this.approve(project, cardId);
    return true;
  }

  /**
   * Wake cards paused for quota now: each resends its message in the same session, on the same branch (never a
   * cancel). A refusal just pauses it again. Returns the ids of the cards woken.
   */
  wakeQuota(match: QuotaPauseMatch): string[] {
    const woken: string[] = [];
    for (const [key, pause] of this.pauses) {
      const hit =
        "project" in match
          ? pause.project === match.project
          : pause.runtime === match.runtime && pause.window === match.window;
      if (!hit) continue;
      pause.wake();
      woken.push(key.slice(pause.project.length + 1));
    }
    return woken;
  }

  /** Cards parked until other cards end, with what they wait for: their agent slots are free. */
  parkedCards(): Array<{ project: string; card: string; waitFor: string[] }> {
    return [...this.parked.values()].map(({ project, card, waitFor }) => ({ project, card, waitFor }));
  }

  /**
   * Wake the parked cards of a project whose awaited cards have all ended (done, cancelled, blocked or gone), given
   * its current cards. Each continues where it stopped, in the same session and worktree; one whose awaited fix
   * ended blocked is told so, rather than waiting forever. Returns the ids woken.
   */
  resumeParked(project: string, cards: Card[]): string[] {
    const status = (id: string) => cards.find((c) => c.id === id)?.status;
    const ended = (id: string) => {
      const s = status(id);
      return s === undefined || s === "done" || s === "cancelled" || s === "blocked";
    };
    const woken: string[] = [];
    for (const [key, p] of this.parked)
      if (p.project === project && p.waitFor.every(ended)) {
        this.wakeParked(
          key,
          p.waitFor.filter((id) => status(id) === "blocked"),
        );
        woken.push(p.card);
      }
    return woken;
  }

  private wakeParked(key: string, blocked: string[] = []): void {
    const p = this.parked.get(key);
    if (!p) return;
    this.parked.delete(key);
    p.wake(blocked);
  }

  /** Running cards whose fang may yield its slot at its next turn boundary: in a conversation, not parked. */
  pausable(): Card[] {
    return [...this.active.entries()]
      .filter(([key, e]) => e.conversing && e.fang && !e.cancelled && !e.pauseFor && !this.parked.has(key))
      .map(([, e]) => e.card);
  }

  /**
   * Ask a running card to keep its work and yield its slot at its next turn boundary, until `waitFor` have ended.
   * Returns false if it cannot be paused.
   */
  requestPause(project: string, cardId: string, waitFor: string[]): boolean {
    const key = `${project}/${cardId}`;
    const entry = this.active.get(key);
    if (!entry?.conversing || entry.pauseFor || this.parked.has(key)) return false;
    entry.pauseFor = waitFor;
    return true;
  }

  /** Whether a running card was asked to yield its slot and has not resumed since (parked, or about to park). */
  pauseRequested(project: string, cardId: string): boolean {
    const key = `${project}/${cardId}`;
    return this.parked.has(key) || (this.active.get(key)?.pauseFor ?? null) !== null;
  }

  /** Apply an edited card (budget, criteria, dependencies, scope) to a running card. Returns false if not running. */
  amend(project: string, card: Card): boolean {
    const entry = this.active.get(`${project}/${card.id}`);
    if (!entry) return false;
    entry.card = { ...card, status: entry.card.status };
    return true;
  }

  private current(project: Project, card: Card): Card {
    return this.active.get(`${project.slug}/${card.id}`)?.card ?? card;
  }

  private cancelledWhy(project: Project, card: Card): string | null {
    return this.active.get(`${project.slug}/${card.id}`)?.cancelled ?? null;
  }

  /** The UI routes a user message for a waiting fang here. Returns false if nobody waits for it. */
  deliverReply(sessionId: string, text: string): boolean {
    const take = this.waiterFor(sessionId, text);
    if (!take) return false;
    // Recorded before anything resumes, so it precedes the heart's message that passes it on.
    this.d.sessions.recordReply(sessionId, text);
    take();
    return true;
  }

  /** What hands a user message to whatever this fang waits for, or null if it waits for nothing. */
  private waiterFor(sessionId: string, text: string): (() => void) | null {
    // A message is never an approval: it answers a pending write request without writing anything.
    const write = [...this.writes.values()].find((p) => p.sessionId === sessionId);
    if (write) return () => this.decideWrite(write.request.id, { kind: "reply", text });
    // Nor does it widen a write scope: only the user's tap does.
    const scope = [...this.scopes.values()].find((p) => p.sessionId === sessionId);
    if (scope) return () => this.decideScope(scope.id, { kind: "reply", text });
    const waiter = this.replyWaiters.get(sessionId);
    if (!waiter) return null;
    return () => {
      this.replyWaiters.delete(sessionId);
      waiter(text);
    };
  }

  /** The user approved a high-risk merge (after biometric confirmation). */
  approve(project: string, cardId: string): boolean {
    const k = `${project}/${cardId}`;
    const fn = this.approvals.get(k);
    // A second approve (a double tap, another device, a retried request) finds the card merging: nothing to do.
    if (!fn) return this.merging.has(k);
    this.approvals.delete(k);
    this.merging.add(k);
    fn();
    return true;
  }

  /** Whether a running card was approved and is merging now (until its merge ends, either way). */
  isMerging(project: string, cardId: string): boolean {
    return this.merging.has(`${project}/${cardId}`);
  }

  pendingApprovals(): string[] {
    return [...this.approvals.keys()];
  }

  /** Requests to widen a card's write scope, waiting for the user's tap. */
  pendingScopes(): Array<{ id: string; project: string; card: string; paths: string[]; question: string }> {
    return [...this.scopes.values()].map(({ id, project, card, paths, question }) => ({
      id,
      project,
      card,
      paths,
      question,
    }));
  }

  /** The user approved (tap), refused, or answered in the chat a request to widen a write scope. */
  decideScope(id: string, decision: WriteDecision): boolean {
    const pending = this.scopes.get(id);
    if (!pending) return false;
    this.scopes.delete(id);
    pending.decide(decision);
    return true;
  }

  pendingWrites(): WriteRequest[] {
    return [...this.writes.values()].map((p) => p.request);
  }

  /** The user approved (after biometric confirmation) or rejected a write request. */
  decideWrite(id: string, decision: WriteDecision): boolean {
    const pending = this.writes.get(id);
    if (!pending) return false;
    this.writes.delete(id);
    pending.decide(decision);
    return true;
  }

  /**
   * Record that a blocked card is to run again from its branch, with why it was blocked and why it is retried, and
   * say so on its issue. The caller puts the card back in Ready.
   *
   * `from: "scratch"` is the only way a card starts over (FIX-63): its open pull requests are closed with a comment,
   * their branch is kept, and the next run starts a new branch from the default branch.
   */
  async prepareRetry(
    project: Project,
    card: Card,
    reason: string,
    from: RetryFrom = "branch",
    auto?: { cause: BlockCause; blocked: string },
  ): Promise<{ branch: string; found: boolean; closed: number[] }> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const git = new Git(repo.path);
    if ((await git.tryRun("remote", "get-url", "origin")).ok) await git.tryRun("fetch", "--prune", "origin");
    if (from === "scratch") return this.prepareScratch(project, card, git, reason);
    const branch = this.branchOf(project.slug, card);
    const found = (await findCardBranch(git, branch)).ref !== null;
    const blocked = auto?.blocked ?? this.blockedWhy(project.slug, card.id);
    const where = found
      ? `It continues on branch \`${branch}\`, keeping its work.`
      : `Branch \`${branch}\` no longer exists: it starts again from the default branch.`;
    await this.d.backend.comment(
      project,
      card,
      `### boros retries this card\n\n${reason}\n\n${where}\n\n**It was blocked because:** ${auto ? `(\`${auto.cause}\`) ` : ""}${blocked}`,
    );
    this.saveRetry(project.slug, card.id, { reason, blocked, found, branch, cause: auto?.cause });
    return { branch, found, closed: [] };
  }

  /** Restart a card from scratch: close its pull requests with a comment and record a new branch for its next run. */
  private async prepareScratch(
    project: Project,
    card: Card,
    git: Git,
    reason: string,
  ): Promise<{ branch: string; found: boolean; closed: number[] }> {
    const old = this.branchOf(project.slug, card);
    const branch = await unusedBranch(git, branchName(card));
    const blocked = this.blockedWhy(project.slug, card.id);
    const closed = await this.d.backend.closePullRequests(
      project,
      card,
      `Closed: card ${card.id} restarts from scratch on branch \`${branch}\`, as asked: ${reason}\n\nThis branch is kept with its work.`,
    );
    this.d.db.kvSet(`pr:${project.slug}/${card.id}`, "");
    // The discarded work's failing CI log says nothing about the new branch.
    this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
    const prs =
      closed.length > 0 ? `Closed its pull request(s) ${closed.map((n) => `#${n}`).join(", ")}; ` : "";
    await this.d.backend.comment(
      project,
      card,
      `### boros restarts this card from scratch\n\n${reason}\n\n${prs}branch \`${old}\` is kept. The next run starts branch \`${branch}\` from the default branch.\n\n**It was blocked because:** ${blocked}`,
    );
    this.saveRetry(project.slug, card.id, { reason, blocked, found: false, branch, scratch: true });
    return { branch, found: false, closed };
  }

  /**
   * Before a restart that cannot wait for it (a self-update past its drain deadline): commit the card's work on its
   * branch and record a retry, so after the restart it continues on that branch instead of starting over.
   */
  async checkpoint(project: Project, card: Card): Promise<void> {
    const worktree = this.worktreeOf(project.slug, card);
    // Its agents resume after the restart, told why it happened.
    this.resumable.setReason(project.slug, card.id, DRAIN_REASON);
    if (existsSync(worktree)) await this.keepWork(worktree, `wip(${card.id}): kept for a restart`);
    // A retry already continues on its branch, with the reason it was retried.
    if (this.isRetry(project.slug, card.id)) return;
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const branch = this.branchOf(project.slug, card);
    const found = (await findCardBranch(new Git(repo.path), branch)).ref !== null;
    this.saveRetry(project.slug, card.id, {
      reason: "boros restarted to update itself while this card ran; it continues where it stopped.",
      blocked: "It was not blocked: its run was checkpointed for a restart of boros.",
      found,
      branch,
    });
  }

  /** The cards running now, by project slug and card id. */
  activeCards(): Array<{ project: string; card: Card }> {
    return [...this.active.entries()].map(([key, entry]) => ({
      project: key.slice(0, key.indexOf("/")),
      card: entry.card,
    }));
  }

  isRetry(project: string, cardId: string): boolean {
    return this.retryOf(project, cardId) !== null;
  }

  private retryOf(project: string, cardId: string): Retry | null {
    const value = this.d.db.kvGet(`retry:${project}/${cardId}`);
    return value ? Retry.parse(JSON.parse(value)) : null;
  }

  private saveRetry(project: string, cardId: string, retry: Retry | null): void {
    this.d.db.kvSet(`retry:${project}/${cardId}`, retry ? JSON.stringify(retry) : "");
  }

  /**
   * The branch of the card's latest run, which a retry continues on. It is named after the title the card had when
   * the branch was started, so it is read back rather than derived again: the title may have changed since.
   */
  private branchOf(project: string, card: Card): string {
    const retry = this.retryOf(project, card.id)?.branch;
    if (retry) return retry;
    const run = this.d.db.kvGet(`branch:${project}/${card.id}`);
    if (run) return run;
    // Runs from before the branch was recorded: their pull request names it.
    const pr = this.d.db.kvGet(`pr:${project}/${card.id}`);
    return pr ? SavedPullRequest.parse(JSON.parse(pr)).branch : branchName(card);
  }

  private blockedWhy(project: string, cardId: string): string {
    const last = this.d.db.get<{ text: string }>(
      `SELECT m.text FROM messages m JOIN sessions s ON s.id = m.session_id
       WHERE s.project = ? AND s.card_id = ? AND m.role = 'system' AND m.text LIKE ?
       ORDER BY m.at DESC, m.rowid DESC LIMIT 1`,
      project,
      cardId,
      `${STOPPED}%`,
    );
    return last ? last.text.slice(STOPPED.length) : "no reason was recorded.";
  }

  /**
   * Whether the card's last run was cut short (the heart was killed): it left its worktree, or the next run was
   * killed too while reopening it (`interrupted:`). A run that ends removes its worktree itself.
   */
  private interrupted(project: string, card: Card): boolean {
    if (existsSync(this.worktreeOf(project, card))) return true;
    return Boolean(this.d.db.kvGet(`interrupted:${project}/${card.id}`));
  }

  /** The card's worktree folder (ADR 0035: named after its id in a filesystem-safe form). */
  worktreeOf(project: string, card: Card): string {
    const dir = join(this.d.worktreesDir, project);
    return join(
      dir,
      worktreeName(card, (name) => existsSync(join(dir, name))),
    );
  }

  /**
   * The branch a run works on. A retry keeps the name of the earlier work; any other run also keeps it while that
   * branch exists on the remote (it holds the card's pull request) or was left by an interrupted run, and otherwise
   * names its branch after the current title. Reads the refs last fetched.
   */
  private async runBranch(project: string, card: Card, git: Git): Promise<string> {
    const earlier = this.branchOf(project, card);
    if (this.isRetry(project, card.id)) return earlier;
    const { ref, remote } = await findCardBranch(git, earlier);
    const keep = remote !== null || (ref !== null && this.interrupted(project, card));
    return keep ? earlier : branchName(card);
  }

  /**
   * The card's worktree. A run continues on the card's existing branch whenever that branch is on the remote (its
   * pull request is never overwritten, FIX-63), the card is retried or its last run was interrupted (its branch may
   * hold the only copy of its work); otherwise it starts the branch from the default branch. Only a restart from scratch (a retry `scratch`) starts over, on a new branch. A retry whose branch is
   * gone says so on the issue.
   */
  private async openWorktree(
    project: Project,
    card: Card,
    git: Git,
    worktree: string,
    branch: string,
    base: string,
  ): Promise<{ resumed: boolean; remote: string | null; scratch: boolean; interrupted: boolean }> {
    const retry = this.retryOf(project.slug, card.id);
    const scratch = retry?.scratch === true;
    const interrupted = this.interrupted(project.slug, card);
    // Recorded before the leftover worktree goes: a kill before the new one is added must not lose this.
    const marker = `interrupted:${project.slug}/${card.id}`;
    if (interrupted) this.d.db.kvSet(marker, "1");
    // A run cut short by a restart leaves its worktree behind: keep what is in it, on its branch.
    if (existsSync(worktree))
      await this.keepWork(worktree, `wip(${card.id}): kept before ${retry ? "a retry" : "a new run"}`);
    await git.removeWorktree(worktree);
    if ((await git.tryRun("remote", "get-url", "origin")).ok) await git.tryRun("fetch", "--prune", "origin");
    // An interrupted run keeps a branch that was never pushed, like a retry.
    const start = await cardStart(git, branch, { retry: retry !== null || interrupted, fresh: scratch });
    if (start.kind === "resume") {
      if (start.ref.startsWith("refs/remotes/"))
        await git.run("branch", "--no-track", "-f", branch, start.ref);
      mkdirSync(dirname(worktree), { recursive: true });
      await git.run("worktree", "add", worktree, branch);
      this.d.db.kvSet(marker, "");
      return { resumed: true, remote: start.remote, scratch: false, interrupted };
    }
    if (retry?.found) {
      await this.d.backend.comment(
        project,
        card,
        `### boros retries this card from the default branch\n\nBranch \`${branch}\` no longer exists.`,
      );
      this.saveRetry(project.slug, card.id, { ...retry, found: false });
    }
    await git.addWorktree(worktree, branch, base);
    this.d.db.kvSet(marker, "");
    // The new branch exists now: a later restart continues on it.
    if (retry && scratch) this.saveRetry(project.slug, card.id, { ...retry, scratch: false });
    return { resumed: false, remote: null, scratch, interrupted };
  }

  /**
   * The card's pull request: the one saved for its branch while it is open or can be opened again, otherwise a new
   * one.
   */
  private async pullRequest(
    project: Project,
    card: Card,
    git: Git,
    resumed: { remote: string | null },
    open: { branch: string; base: string; title: string; body: string },
  ): Promise<{ number: number; url: string }> {
    const key = `pr:${project.slug}/${card.id}`;
    const saved = this.d.db.kvGet(key);
    const known = saved ? SavedPullRequest.parse(JSON.parse(saved)) : null;
    let replaced: number | null = null;
    if (known?.branch === open.branch) {
      const state = await this.d.backend.pullRequestState(project, card, known.number);
      const usable =
        state === "open" ||
        (state === "closed" && (await this.d.backend.reopenPullRequest(project, card, known.number)));
      if (usable) return { number: known.number, url: known.url };
      replaced = known.number;
    }
    let pr: { number: number; url: string };
    try {
      pr = await this.d.backend.openPullRequest(project, card, open.branch, open.base, open.title, open.body);
    } catch (e) {
      // A pull request opened before the heart recorded them: find it by the commit the branch had.
      if (!resumed.remote || !/already exists/i.test(e instanceof Error ? e.message : String(e))) throw e;
      // The push has moved the pull request's head to the new commit; GitHub may not show that yet.
      const pushed = await git.run("rev-parse", `refs/heads/${open.branch}`);
      const number = await findPullRequest(git, pushed, resumed.remote);
      const repo = project.repos.find((r) => r.name === card.repo);
      if (number === null || !repo) throw e;
      pr = { number, url: `https://github.com/${repo.github}/pull/${number}` };
    }
    this.d.db.kvSet(key, JSON.stringify({ branch: open.branch, number: pr.number, url: pr.url }));
    if (replaced !== null)
      await this.d.backend.comment(
        project,
        card,
        `### boros opened a new pull request\n\nPull request #${replaced} was merged or cannot be reopened: #${pr.number} replaces it, from the same branch \`${open.branch}\`.`,
      );
    return pr;
  }

  /** The pull request saved for the card's branch, when it is already merged. */
  private async mergedPullRequest(project: Project, card: Card): Promise<SavedPullRequest | null> {
    const saved = this.d.db.kvGet(`pr:${project.slug}/${card.id}`);
    const known = saved ? SavedPullRequest.parse(JSON.parse(saved)) : null;
    if (!known || known.branch !== this.branchOf(project.slug, card)) return null;
    const state = await this.d.backend.pullRequestState(project, card, known.number);
    return state === "merged" ? known : null;
  }

  /** Mark a card done whose pull request merged without the run that opened it recording so. */
  private async finishMerged(
    project: Project,
    card: Card,
    repoPath: string,
    pr: SavedPullRequest,
  ): Promise<Outcome> {
    await this.d.backend.comment(
      project,
      card,
      `### boros marks this card done\n\nPull request #${pr.number} is already merged: ${pr.url}\n\nThe card does not run again.`,
    );
    this.d.recordMerge(project, card, repoPath, false);
    await this.d.setCardStatus(project, card, "done");
    this.saveRetry(project.slug, card.id, null);
    this.forgetApproval(project.slug, card.id);
    // The heart may have leased the card's scope when it launched this run.
    this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
    this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
    this.d.merged?.(project);
    return "merged";
  }

  /** Commit whatever is uncommitted in a worktree, so it stays on the card's branch. */
  private async keepWork(worktree: string, message: string): Promise<boolean> {
    return new Git(worktree).commitAll(message);
  }

  async run(project: Project, card: Card): Promise<Outcome> {
    const key = `${project.slug}/${card.id}`;
    this.active.set(key, {
      card,
      fang: null,
      cancelled: null,
      research: null,
      extendedTo: null,
      conversing: false,
      pauseFor: null,
    });
    let outcome: Outcome | null = null;
    try {
      outcome = await this.execute(project, card);
      return outcome;
    } catch (e) {
      // Offline: the card is held, never blocked; it resumes with its session when the connection returns.
      if (this.heldRuns.delete(key)) {
        outcome = "held";
        return outcome;
      }
      // A run that crashed leaves nobody to move its card on: it is blocked with the error as its reason.
      await this.blockCrashed(project, card, e);
      throw e;
    } finally {
      const fang = this.active.get(key)?.fang;
      if (fang) {
        this.questions.delete(fang);
        this.freshStarts.delete(fang);
      }
      // The run ended in this process: nothing of it is left for a restart to resume, unless it is held.
      if (outcome !== "held") this.resumable.forget("fang", project.slug, card.id);
      this.restarts.delete(key);
      this.active.delete(key);
      this.parked.delete(key);
      if (outcome && ENDED.has(outcome)) this.removeAgentTemp(project, card);
    }
  }

  /** Block a card whose run threw, unless it already ended; never throws, the caller reports the error. */
  private async blockCrashed(project: Project, card: Card, error: unknown): Promise<void> {
    const why = `The run crashed: ${error instanceof Error ? error.message : String(error)}`;
    const fang = this.active.get(`${project.slug}/${card.id}`)?.fang ?? null;
    try {
      const now = (await this.d.backend.listCards(project)).find((c) => c.id === card.id);
      if (now && (now.status === "done" || now.status === "cancelled")) return;
      this.saveRetry(project.slug, card.id, null);
      const plan = this.planRecovery(project, card, "crash", why);
      await this.d.setCardStatus(project, card, "blocked");
      // The comment is a courtesy: the status and the notification below matter more.
      await this.d.backend.comment(project, card, stopComment("crash", why, plan)).catch(() => {});
      if (fang) {
        this.d.tell(project.slug, fang, `${STOPPED}${why}`);
        this.d.sessions.end(fang);
      }
      this.d.notify("card.blocked", `${card.id} blocked`, why.slice(0, 200), `/p/${project.slug}`);
    } catch (e) {
      this.d.notify("heart.problem", `Could not block ${card.id}`, String(e).slice(0, 200));
    }
  }

  /** Remove the temporary folders the card's sessions got from their runtime (the per-cwd folder of its worktree). */
  private removeAgentTemp(project: Project, card: Card): void {
    const worktrees = [this.d.worktreesDir];
    try {
      worktrees.push(realpathSync(this.d.worktreesDir));
    } catch {
      // No worktrees folder left to resolve: the path as configured is the one sessions ran in.
    }
    // A card made before ADR 0035 may have run in the folder of its old id.
    const folders = [fileSafeCardRef(card.id), ...(card.alias ? [card.alias] : [])];
    const names = new Set(
      worktrees.flatMap((w) => folders.map((f) => cwdFolderName(join(w, project.slug, f)))),
    );
    for (const root of this.d.agentTempDirs ?? [])
      for (const name of names) rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3 });
  }

  private async execute(project: Project, card: Card): Promise<Outcome> {
    const s = this.d.settings.get();
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`unknown repo ${card.repo}`);
    // The run an automatic retry follows may have failed after its merge landed (FIX-59): nothing is left to do. A
    // retry the user or the head asked for runs, and opens a new pull request.
    if (this.retryOf(project.slug, card.id)?.cause) {
      const merged = await this.mergedPullRequest(project, card);
      if (merged) return await this.finishMerged(project, card, repo.path, merged);
    }
    const risk = effectiveRisk(card, project.slug);
    const git = new Git(repo.path);
    const worktree = this.worktreeOf(project.slug, card);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    // Pruned: a branch deleted on the remote (its pull request closed) must not count as the card's.
    if (hasRemote) await git.tryRun("fetch", "--prune", "origin");
    const branch = await this.runBranch(project.slug, card, git);
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;

    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      new Date().toISOString(),
    );
    try {
      await this.d.setCardStatus(project, card, "in_progress");
      this.d.db.kvSet(`branch:${project.slug}/${card.id}`, branch);
      const start = await this.openWorktree(project, card, git, worktree, branch, base);
      const retry = this.retryOf(project.slug, card.id);
      const startSha = await new Git(worktree).head();
      // Read in every run, so a reason recorded for a run that never restarted does not outlive it.
      const restartReason = this.resumable.takeReason(project.slug, card.id);
      if (start.interrupted) this.restarts.set(`${project.slug}/${card.id}`, restartReason);
      const cause = start.resumed ? retry?.cause : undefined;
      // A run the heart's restart cut short resumes its fang with its whole context. A retry for a cause the heart
      // remedies first (a rebase) starts a fresh fang, as any retry does.
      const previous =
        start.interrupted && cause === undefined
          ? this.resumable.interrupted("fang", project.slug, card.id, worktree)
          : null;
      this.d.notify("card.started", `${card.id} started`, card.title, `/p/${project.slug}`);

      const references = await this.d.references.checkoutAll(card.references);
      const brief = cardBrief(project, { ...card, risk }, { references, preyDir: this.d.preyDir });
      const readDirs = [
        ...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path),
        ...references.map((r) => r.dir),
        this.d.preyDir,
      ];
      const fangSpec: StartSession = {
        project: project.slug,
        kind: "fang",
        role: "fang",
        risk,
        title: `${card.id} ${card.title}`,
        cardId: card.id,
        cwd: worktree,
        level: "executor",
        instructions: this.d.instructions.fang(
          [
            brief,
            await this.relatedFacts(project, card, worktree),
            retry
              ? retryBrief(retry, start, branch, defaultBranch)
              : start.resumed
                ? resumeBrief(branch)
                : "",
            this.d.db.kvGet(ciLogKey(project.slug, card.id)) ?? "",
            retry?.cause === "conflict" || retry?.cause === "ci_failed"
              ? (this.d.conflictProtocol?.() ?? "")
              : "",
          ]
            .filter((x) => x !== "")
            .join("\n\n"),
        ),
        readDirs,
        skillDirs: [],
        allowWebSearch: false,
      };
      // Resumed under its own id: its history, its cost and its chat in the apps carry on.
      const fang = this.d.sessions.start(
        previous ? { ...fangSpec, id: previous.session, resume: previous.runtimeSessionId } : fangSpec,
      );
      this.resumable.remember("fang", project.slug, card.id, fang.id, worktree);
      const implement = "Implement this card now. Finish with the boros-report block.";
      if (previous)
        this.freshStarts.set(fang.id, async () => {
          await this.d.backend
            .comment(project, card, freshSessionNote("fang", restartReason))
            .catch((e: unknown) =>
              this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
            );
          this.d.sessions.end(fang.id);
          this.d.sessions.start({ ...fangSpec, id: fang.id });
          return freshAfterRestartMessage(restartReason, implement);
        });
      const entry = this.active.get(`${project.slug}/${card.id}`);
      if (entry) {
        entry.fang = fang.id;
        entry.research = { risk, brief, readDirs };
      }
      const cancelled = () => this.cancelled(project, card, fang.id, worktree);

      const windowStart = this.d.windowPct();
      // A retry for a conflict or a failed CI starts on the current default branch (ADR 0040).
      let rebased = false;
      let resolution: FangReport | null = null;
      // The heart's lessons commits vanish into the squash a conflicted rebase makes: keep their diffs to judge by.
      let heartLessonDiffs: string[] = [];
      if (cause === "conflict" || cause === "ci_failed") {
        heartLessonDiffs = await lessonDiffs(new Git(worktree), card.id, base);
        const step = await this.rebaseRetry(project, card, fang.id, worktree, base, defaultBranch);
        if (step.kind === "cancelled") return await cancelled();
        if (step.kind === "stopped")
          return await this.stop(project, card, fang.id, worktree, step.why, "conflict");
        rebased = step.moved;
        resolution = step.report;
        // Publish the rebase at once: a run that stops later keeps its work on top of it, so the next retry finds
        // the local branch ahead of the remote one instead of resetting it to the pre-rebase remote branch.
        if (hasRemote && rebased) await new Git(worktree).push(branch, { rewritten: true });
      }
      // A conflict or a cancelled CI says nothing against the change: it is not implemented again.
      let report =
        cause === "conflict" || cause === "ci_cancelled"
          ? (resolution ?? unchangedReport(cause, defaultBranch))
          : await this.converse(
              project,
              card,
              fang.id,
              worktree,
              previous
                ? fangRestartMessage(restartReason, await restartHead(worktree, branch, base))
                : implement,
            );
      if (!report || this.cancelledWhy(project, card)) return await cancelled();
      await this.followUp(project, card, report.findings, fang.id, worktree, base);
      if (report.status === "blocked")
        return await this.stop(project, card, fang.id, worktree, report.summary, this.blockCause(report));

      // Enforce the write scope: the fang may only change files inside the card's scope (safety rule).
      card = this.current(project, card);
      const inScope = scopeMatcher(card);
      const wt = new Git(worktree);
      await wt.commitAll(report.commitMessage ?? pullRequestTitle(card));
      const changed = await wt.changedFiles(base);
      // Lessons the heart committed to this branch, before they left card branches, are not the fang's changes.
      const heartLessons =
        start.resumed &&
        changed.includes(LESSONS_FILE) &&
        (await branchHasOnlyHeartLessons(wt, card.id, base, heartLessonDiffs));
      const outside = changed.filter((f) => !inScope(f) && !(heartLessons && f === LESSONS_FILE));
      if (outside.length > 0) {
        return await this.stop(
          project,
          card,
          fang.id,
          worktree,
          `Changed files outside the write scope: ${outside.join(", ")}`,
          "out_of_scope",
          outside,
        );
      }
      if (changed.length === 0)
        return await this.stop(project, card, fang.id, worktree, "No changes were produced.", "no_changes");
      // Only a report whose work stands: a card stopped for its scope keeps no decisions.
      await this.recordDecisions(project, card, report, fang.id);
      this.keepLessons(project, card, report);

      // CI only runs again on a new commit, also when the retry changed nothing.
      if (start.resumed && (await wt.head()) === startSha)
        await wt.run("commit", "--allow-empty", "-m", `chore(${card.id}): retry`);

      // A fang may rebase the card's branch on the default branch (e.g. to resolve a conflict on a retry).
      if (hasRemote) await wt.push(branch, { rewritten: true });
      const pr = await this.pullRequest(project, card, git, start, {
        branch,
        base: defaultBranch,
        title: pullRequestTitle(card),
        body: prBody(
          project,
          card,
          report,
          references,
          this.d.decisions?.assumptions(project.slug, card.id) ?? [],
        ),
      });
      this.d.notify("card.pr_opened", `${card.id}: PR opened`, pr.url, `/p/${project.slug}`);
      await this.d.setCardStatus(project, card, "review");

      // Review loop.
      let rounds = 0;
      for (let round = 1; ; round++) {
        rounds = round;
        if (this.cancelledWhy(project, card)) return await cancelled();
        // The card may have changed while the fang worked (a widened scope, new criteria): review the current one.
        const reviewBrief = cardBrief(
          project,
          { ...this.current(project, card), risk },
          { references, preyDir: this.d.preyDir },
        );
        const widened = await this.widenedFiles(project, this.current(project, card), worktree, base);
        const findings = await this.reviewRound(
          project,
          card,
          risk,
          worktree,
          base,
          widened ? `${reviewBrief}\n\n${widened}` : reviewBrief,
          pr.number,
          fang.id,
        );
        if (findings.length === 0) break;
        if (round >= s.quality.maxReviewRounds) {
          return await this.stop(
            project,
            card,
            fang.id,
            worktree,
            `Review still requests changes after ${round} rounds:\n${findings.join("\n")}`,
            "review_exhausted",
          );
        }
        this.d.notify(
          "card.review_changes",
          `${card.id}: review asked for changes`,
          findings.slice(0, 3).join("; "),
          `/p/${project.slug}`,
        );
        this.d.sessions.setPhase(fang.id, "fix");
        report = await this.converse(
          project,
          card,
          fang.id,
          worktree,
          withFacts(
            `The review requested changes. Address every finding, then finish with the boros-report block:\n${findings.map((f, i) => `${i + 1}. ${f}`).join("\n")}`,
            await this.relatedFacts(project, card, worktree),
          ),
        );
        if (!report || this.cancelledWhy(project, card)) return await cancelled();
        await this.followUp(project, card, report.findings, fang.id, worktree, base);
        if (report.status !== "done")
          return await this.stop(project, card, fang.id, worktree, report.summary, this.blockCause(report));
        await this.recordDecisions(project, card, report, fang.id);
        this.keepLessons(project, card, report);
        await wt.commitAll(`fix(${card.id}): address review findings`);
        if (hasRemote) await wt.push(branch, { rewritten: true });
      }

      const firstPass = !retry && rounds === 1 && !this.escalated.has(fang.id);
      this.escalated.delete(fang.id);
      // Approval for high risk (decision 23).
      if (needsApproval(risk, s.quality.approvalRisks)) {
        if (!(await this.approvedBefore(project.slug, card.id, git, branch))) {
          await this.d.setCardStatus(project, card, "awaiting_approval");
          this.d.notify(
            "card.high_risk_approval",
            `${card.id} needs your approval`,
            `High-risk change ready to merge: ${pr.url}`,
            `/p/${project.slug}/board`,
          );
          await this.awaitApproval(project.slug, card.id);
          if (!this.cancelledWhy(project, card)) await this.keepApproval(project.slug, card.id, git, branch);
        }
        if (!this.cancelledWhy(project, card)) await this.startMerging(project, card);
      }
      const outcome = await this.swallow({
        project,
        card,
        risk,
        git,
        worktree,
        branch,
        base,
        defaultBranch,
        hasRemote,
        pr,
        fang: fang.id,
        report,
        firstPass,
        windowStart,
        cause,
      });
      // The merge ran its course: an approval is only kept across a crash.
      this.forgetApproval(project.slug, card.id);
      return outcome;
    } catch (e) {
      if (await this.holdOffline(project, card, e)) this.heldRuns.add(`${project.slug}/${card.id}`);
      throw e;
    } finally {
      this.merging.delete(`${project.slug}/${card.id}`);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      // A held card's worktree holds its work in progress: its next run continues in it.
      if (!this.heldRuns.has(`${project.slug}/${card.id}`))
        await git.removeWorktree(worktree).catch(() => {});
    }
  }

  private keepLessons(project: Project, card: Card, report: FangReport): void {
    const lessons = report.lessons.filter((l) => l.scope === "project").map((l) => l.text);
    this.d.recordLessons(project, card, lessons);
  }

  /** Wait for the user's approval of a high-risk merge; the card's run holds nothing else meanwhile. */
  awaitApproval(project: string, cardId: string): Promise<void> {
    return new Promise<void>((resolve) => this.approvals.set(`${project}/${cardId}`, resolve));
  }

  /** Whether a running card is only waiting for the user's approval to merge: a restart interrupts nothing of it. */
  awaitingApproval(project: string, cardId: string): boolean {
    return this.approvals.has(`${project}/${cardId}`);
  }

  /**
   * What a card left awaiting approval by an earlier process needs to merge once approved: its pull request and its
   * fang's final report. Null when either is unknown, so the card cannot wait for approval again.
   */
  private parkedApproval(
    project: string,
    cardId: string,
  ): { pr: SavedPullRequest; fang: string; report: FangReport } | null {
    const saved = this.d.db.kvGet(`pr:${project}/${cardId}`);
    const pr = saved ? SavedPullRequest.safeParse(JSON.parse(saved)) : null;
    if (!pr?.success) return null;
    const fangs = this.d.db.all<{ id: string }>(
      "SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = 'fang' ORDER BY started_at DESC, rowid DESC",
      project,
      cardId,
    );
    for (const { id } of fangs) {
      const report = this.d.sessions
        .messages(id)
        .filter((m) => m.role === "assistant")
        .map((m) => parseFangReport(m.text))
        .filter((r) => r !== null)
        .at(-1);
      if (report) return report.status === "done" ? { pr: pr.data, fang: id, report } : null;
    }
    return null;
  }

  /** Whether a card found awaiting approval after a restart can wait for it again (see resumeApproval). */
  canResumeApproval(project: string, cardId: string): boolean {
    return this.parkedApproval(project, cardId) !== null;
  }

  /**
   * After a restart, a card that was awaiting approval waits for it again: its pull request stays as it is until the
   * user approves, then it merges like any approved card. Check canResumeApproval first.
   */
  async resumeApproval(project: Project, card: Card): Promise<Outcome> {
    const key = `${project.slug}/${card.id}`;
    const worktree = this.worktreeOf(project.slug, card);
    let git: Git | null = null;
    try {
      const parked = this.parkedApproval(project.slug, card.id);
      if (!parked) throw new Error(`${card.id} has no pull request or report to merge after its approval`);
      // Registered inside the try: whatever throws from here on, the finally removes them again.
      this.active.set(key, {
        card,
        fang: parked.fang,
        cancelled: null,
        research: null,
        extendedTo: null,
        conversing: false,
        pauseFor: null,
      });
      const repo = project.repos.find((r) => r.name === card.repo);
      if (!repo) throw new Error(`${card.id} awaits approval for unknown repo "${card.repo}"`);
      git = new Git(repo.path);
      this.d.db.run(
        "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
        project.slug,
        card.id,
        JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
        new Date().toISOString(),
      );
      const branch = parked.pr.branch;
      if (!(await this.approvedBefore(project.slug, card.id, git, branch))) {
        // Stopped between the tap and recording it, or the branch changed since: the approval is asked again.
        if (card.status !== "awaiting_approval")
          await this.d.setCardStatus(project, card, "awaiting_approval");
        await this.awaitApproval(project.slug, card.id);
        if (!this.cancelledWhy(project, card)) await this.keepApproval(project.slug, card.id, git, branch);
      }
      if (!this.cancelledWhy(project, card)) await this.startMerging(project, this.current(project, card));
      const current = this.current(project, card);
      const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
      if (hasRemote) await git.tryRun("fetch", "origin");
      const defaultBranch = await git.defaultBranch();
      const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
      // The worktree of the interrupted run may be left behind: its work is on the branch already.
      await git.removeWorktree(worktree).catch(() => {});
      const { ref } = await findCardBranch(git, branch);
      if (!ref) {
        this.forgetApproval(project.slug, card.id);
        this.saveRetry(project.slug, card.id, null);
        const why = `Branch \`${branch}\` no longer exists: it cannot be merged.`;
        // Nothing is left to merge: a retry would only start the approved work over, which is the user's call.
        const plan: RecoveryPlan = { kind: "digest", why: "the approved branch is gone" };
        this.d.recovery?.record(project.slug, card.id, "crash", why, plan);
        await this.d.setCardStatus(project, current, "blocked");
        await this.d.backend.comment(
          project,
          current,
          stopComment("crash", why, this.d.recovery ? plan : null),
        );
        this.d.tell(project.slug, parked.fang, `${STOPPED}${why}`);
        this.d.notify("card.blocked", `${card.id} blocked`, why, `/p/${project.slug}`);
        return "blocked";
      }
      if (ref.startsWith("refs/remotes/")) await git.run("branch", "--no-track", "-f", branch, ref);
      mkdirSync(dirname(worktree), { recursive: true });
      await git.run("worktree", "add", worktree, branch);
      const outcome = await this.swallow({
        project,
        card: current,
        risk: effectiveRisk(current, project.slug),
        git,
        worktree,
        branch,
        base,
        defaultBranch,
        hasRemote,
        pr: parked.pr,
        fang: parked.fang,
        report: parked.report,
        // Interrupted by a restart: not evidence of a first pass.
        firstPass: false,
        windowStart: "unknown",
      });
      this.forgetApproval(project.slug, card.id);
      return outcome;
    } catch (e) {
      // Offline (FIX-77): held, its approval kept; it merges once the connection returns.
      if (await this.holdOffline(project, card, e)) return "held";
      // As in run(): a crash leaves nobody to move the card on, so it is blocked with the error as its reason. An
      // approval already given stays recorded: the same files merge without asking again.
      await this.blockCrashed(project, card, e);
      throw e;
    } finally {
      this.active.delete(key);
      this.merging.delete(key);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git?.removeWorktree(worktree).catch(() => {});
    }
  }

  /**
   * The approved card is merging: the board shows it at once, without its Approve button, until the merge ends (done,
   * or blocked with the reason it failed).
   */
  private async startMerging(project: Project, card: Card): Promise<void> {
    this.merging.add(`${project.slug}/${card.id}`);
    if (card.status !== "merging") await this.d.setCardStatus(project, card, "merging");
  }

  private approvalKey(project: string, cardId: string): string {
    return `approved:${project}/${cardId}`;
  }

  /**
   * Record that the user approved the files of the card's branch as they stand, so a crash before its merge does not
   * lose the approval. The tree, not the commit: a retry adds commits that may change nothing.
   */
  private async keepApproval(project: string, cardId: string, git: Git, branch: string): Promise<void> {
    const { ref } = await findCardBranch(git, branch);
    if (!ref) return;
    this.d.db.kvSet(this.approvalKey(project, cardId), await git.run("rev-parse", `${ref}^{tree}`));
  }

  /** Whether the user already approved exactly the files the card's branch holds now. */
  private async approvedBefore(project: string, cardId: string, git: Git, branch: string): Promise<boolean> {
    const approved = this.d.db.kvGet(this.approvalKey(project, cardId));
    if (!approved) return false;
    const { ref } = await findCardBranch(git, branch);
    return ref !== null && (await git.run("rev-parse", `${ref}^{tree}`)) === approved;
  }

  private forgetApproval(project: string, cardId: string): void {
    this.d.db.run("DELETE FROM kv WHERE key = ?", this.approvalKey(project, cardId));
  }

  /** Swallow: merge, one at a time, only with green (or absent) checks, then digest the card. */
  private async swallow(m: {
    project: Project;
    card: Card;
    risk: Card["risk"];
    git: Git;
    worktree: string;
    branch: string;
    base: string;
    defaultBranch: string;
    hasRemote: boolean;
    pr: { number: number; url: string };
    fang: string;
    report: FangReport;
    firstPass: boolean;
    /** Where the quota window stood when the run started; unknown for a run resumed after a restart. */
    windowStart: number | null | "unknown";
    /** The cause this run recovers from, if it is an automatic retry (ADR 0040). */
    cause?: BlockCause;
  }): Promise<Outcome> {
    const { project, card, risk, git, worktree, branch, base, defaultBranch, hasRemote, pr, report } = m;
    const wt = new Git(worktree);
    const cancelled = () => this.cancelled(project, card, m.fang, worktree);
    if (this.cancelledWhy(project, card)) return await cancelled();
    const merged = await this.d.mergeLock(async () => {
      if (this.cancelledWhy(project, card)) return "cancelled" as const;
      if (hasRemote) {
        // Another card may have merged meanwhile: bring the branch up to date.
        await git.tryRun("fetch", "origin");
        if (!(await wt.rebase(base))) return "conflict" as const;
        await wt.run("push", "--force-with-lease", "origin", branch);
      }
      const state = await this.waitForChecks(project, card, branch);
      if (state === "failure") return "ci_failed" as const;
      if (state === "cancelled") return "ci_cancelled" as const;
      // CI passed: an earlier failure's log no longer says anything about the work.
      this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
      if (this.cancelledWhy(project, card)) return "cancelled" as const;
      await this.d.backend.merge(project, card, pr.number, pullRequestTitle(card));
      return "merged" as const;
    });
    if (merged === "cancelled") return await cancelled();
    if (merged !== "merged") {
      // A conflict resolution that fails CI counts as an attempt of the conflict, which resolves it again.
      const failedResolution = merged === "ci_failed" && m.cause === "conflict";
      // Read outside the merge lock: other cards' merges do not wait for a log.
      let ci: CiFailure | null = null;
      if (merged === "ci_failed") {
        const read = this.d.failedJobs;
        ci = await readCiFailure(read && (() => read(project, card, branch)));
        this.d.db.kvSet(ciLogKey(project.slug, card.id), ciBrief(ci));
      }
      const why =
        merged === "conflict"
          ? `The branch conflicts with ${defaultBranch}; it needs a new run of this card.`
          : merged === "ci_cancelled"
            ? `CI was cancelled ${CI_RUNS} times on the pull request, likely before it ran (no runner available); the code itself did not fail.`
            : failedResolution
              ? `CI failed on the commit that resolved the conflicts with ${defaultBranch}. ${ci?.summary}`
              : `CI failed on the pull request. ${ci?.summary}`;
      const cause = failedResolution ? "conflict" : merged;
      return await this.stop(project, card, m.fang, worktree, why, cause, [], ci ? ciComment(ci) : "");
    }

    // Digest: evidence for the prey, the card report on the issue, general lessons as a prey proposal.
    this.d.recordMerge(project, card, worktree, m.firstPass);
    this.saveRetry(project.slug, card.id, null);
    await this.d.backend.comment(
      project,
      card,
      `### boros card report\n\n- PR: ${pr.url}\n- Risk: ${risk}\n\n${report.summary}\n\n**Decisions**\n${report.decisions.map((x) => `- ${x}`).join("\n") || "- none"}`,
    );
    const general = report.lessons.filter((l) => l.scope === "general");
    if (general.length > 0) await this.d.proposeToPrey(project, card, general).catch(() => {});
    // A run resumed after a restart does not know where the quota window stood when it started.
    if (m.windowStart !== "unknown")
      this.d.db.run(
        "UPDATE runs SET window_pct_start = ?, window_pct_end = ? WHERE card_id = ? AND project = ? AND window_pct_start IS NULL",
        m.windowStart,
        this.d.windowPct(),
        card.id,
        project.slug,
      );
    await this.d.setCardStatus(project, card, "done");
    this.d.sessions.end(m.fang);
    this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
    this.d.merged?.(project);
    return "merged";
  }

  /**
   * Wait for CI to finish (merges hold the lock meanwhile: they are one at a time anyway). CI cancelled, most
   * often because no runner picked the job, runs again up to CI_RUNS times in all: it says nothing about the code.
   */
  async waitForChecks(
    project: Project,
    card: Card,
    branch: string,
  ): Promise<"success" | "failure" | "cancelled" | "none"> {
    const deadline = Date.now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    const poll = this.d.checksPollMs ?? 20_000;
    let runs = 1;
    for (;;) {
      const state = await this.d.backend.checks(project, card, branch);
      if (state === "cancelled" && runs < CI_RUNS) {
        runs++;
        await this.d.backend.rerunChecks(project, card, branch);
      } else if (state !== "pending") return state;
      if (Date.now() > deadline) return "failure";
      await new Promise((r) => setTimeout(r, poll));
    }
  }

  /**
   * Fetch the default branch for the card's agents, whose sandbox cannot, and tell them where the cards their card
   * names stand: status from the backend, merged or not from the default branch (squash merges leave the branch's
   * own commits off it). Empty when the card names no other card.
   */
  private async relatedFacts(project: Project, card: Card, worktree: string): Promise<string> {
    const git = new Git(worktree);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "--prune", "origin");
    const ids = relatedCardIds(card);
    if (ids.length === 0) return "";
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
    const cards = await this.d.backend.listCards(project).catch(() => [] as Card[]);
    const related: RelatedCard[] = [];
    for (const named of ids) {
      const r = resolveCardRef(cards, named);
      const known = r.ok ? r.card : undefined;
      const id = known?.id ?? named;
      // Its merge is in this repository's history only when the card is of this repository.
      const greps = known ? (known.repo === card.repo ? mergeGreps(known) : []) : mergeGreps({ id });
      let mergedAs: string | null = null;
      for (const grep of greps) {
        const log = await git.tryRun("log", base, "-E", `--grep=${grep}`, "--format=%h", "-n", "1");
        if (log.ok && log.out) {
          mergedAs = log.out;
          break;
        }
      }
      related.push({ id, title: known?.title, status: known?.status, mergedAs });
    }
    return relatedCardsBrief(related, base);
  }

  /** One fang turn, handling escalations (needs decision / research) and the token budget until done or blocked. */
  private async converse(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prompt: string,
  ): Promise<FangReport | null> {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    if (entry) entry.conversing = true;
    try {
      return await this.conversation(project, card, sessionId, worktree, prompt);
    } finally {
      if (entry) {
        entry.conversing = false;
        entry.pauseFor = null;
      }
    }
  }

  private async conversation(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prompt: string,
  ): Promise<FangReport | null> {
    const s = this.d.settings.get();
    let message = prompt;
    let alerted = false;
    let failures = 0;
    let invalidWrites = 0;
    /** Set while the card is paused for quota: the window it waits on, and since when. */
    let paused: { window: QuotaWindow; since: Date } | null = null;
    for (;;) {
      // A turn boundary: a critical fix that blocks every card may have asked this one to yield its slot.
      const yieldTo = this.takePause(project, card);
      if (yieldTo) {
        const why = `it yielded its slot to ${yieldTo.join(", ")}, a fix for a bug that blocks every card`;
        const blocked = await this.park(project, card, sessionId, worktree, yieldTo, why);
        if (!blocked) return null;
        message = `${await this.catchUp(worktree, yieldTo)}${blockedNote(blocked)} Then go on with this:\n\n${message}`;
      }
      const turn = await this.watchedTurn(project, card, sessionId, message);
      if (this.cancelledWhy(project, card)) return null;
      if (turn === "stalled") {
        this.freshStarts.delete(sessionId);
        const minutes = this.d.settings.get().cards.stallMinutes;
        return this.heartStop("stalled", {
          status: "blocked",
          summary: `The fang made no progress for ${minutes} minutes, even after a nudge: its work is checkpointed on its branch and its slot freed.`,
          decisions: [],
          lessons: [],
          findings: [],
        });
      }
      // The runtime refused to resume the fang after a restart: the same session starts again, fresh.
      const fresh = turn.resumeRefused ? this.freshStarts.get(sessionId) : undefined;
      this.freshStarts.delete(sessionId);
      if (fresh) {
        message = await fresh();
        continue;
      }
      // An AI that could not do the work at all (quota, login, unreachable, overflowing context) rests, and the card
      // goes on with the next eligible AI of the list (ADR 0031). With none awake, a quota refusal waits as before.
      if (turn.isError && turn.unavailable) {
        const switched = await this.failOver(project, card, sessionId, turn.unavailable);
        if (switched) {
          message = `${switchedNote(switched)} Then go on with this:\n\n${message}`;
          continue;
        }
      }
      // A refusal for quota is not a failure of the agent: wait for the window to reset (or the next retry), then
      // send the same message. A refused retry costs no quota and just keeps the pause.
      if (turn.isError && turn.quota) {
        const first = paused === null;
        paused ??= { window: turn.quota.window === "weekly" ? "weekly" : "session", since: new Date() };
        if (!(await this.waitForQuota(project, card, sessionId, turn.quota, first))) return null;
        continue;
      }
      // A turn that failed because boros is offline is no failure of the agent: hold the card, then send it again.
      if (turn.isError && !turn.quota && this.d.connectivity) {
        if ((await this.d.connectivity.failed(turn.text)) === "offline") {
          if (!(await this.waitOnline(project, card, sessionId))) return null;
          continue;
        }
      }
      if (paused && !turn.isError) {
        this.quotaBack(project, sessionId, paused);
        paused = null;
      }
      // The head may have changed the card (budget, criteria) while the turn ran.
      card = this.current(project, card);
      if (turn.tokens >= card.tokenBudget * s.cards.budgetAlert && !alerted) {
        alerted = true;
        this.d.notify(
          "card.budget_alert",
          `${card.id} used ${Math.round((turn.tokens / card.tokenBudget) * 100)}% of its budget`,
          card.title,
          `/p/${project.slug}`,
        );
      }
      const report = parseFangReport(turn.text);
      // A finished or blocked card ends here even past its budget: the work is done, there is nothing to pay for.
      if (report && (report.status === "done" || report.status === "blocked")) return report;
      // An overrun never replaces what the fang says: the budget grows once by itself and the turn is handled as
      // any other. Past the extended budget the card stops, except for a question only the user may answer, which
      // costs nothing while it waits.
      if (turn.tokens >= this.budgetOf(project, card) && !this.extendBudget(project, card, sessionId, turn)) {
        if (!onlyTheUser(report)) return await this.overrun(project, card, sessionId, turn.tokens, report);
      }
      if (!report) {
        if (turn.isError && ++failures >= s.quality.cardFailureLimit) {
          return this.heartStop("crash", {
            status: "blocked",
            summary: `The agent failed ${failures} times: ${turn.text.slice(-500)}`,
            decisions: [],
            lessons: [],
            findings: [],
          });
        }
        message = "Finish with the boros-report block as described in your instructions.";
        continue;
      }
      // A bug found mid-run is filed at once; one that blocks this card parks it until the fix ends.
      if (report.status === "report_bug") {
        const next = await this.reportBug(project, card, sessionId, worktree, report);
        if (next === null) return null;
        message = next;
        continue;
      }
      let asked: { question: string; context: string } | null = null;
      if (report.status === "write_request") {
        const step = await this.handleWrite(project, card, sessionId, worktree, report);
        if (step.next === "cancel") return null;
        if (step.next === "resume") {
          invalidWrites = step.invalid ? invalidWrites + 1 : 0;
          if (invalidWrites >= s.quality.cardFailureLimit) {
            return {
              status: "blocked",
              summary: `The agent sent ${invalidWrites} invalid write requests. ${step.message}`,
              decisions: [],
              lessons: [],
              findings: [],
            };
          }
          message = step.message;
          continue;
        }
        asked = step;
      }

      // A wider write scope: granted at once inside the repository, judged otherwise, never from a chat answer.
      if (report.status === "needs_decision" && (report.scope ?? []).length > 0) {
        const next = await this.widen(project, card, sessionId, report);
        if (next === null) return null;
        if (next) {
          card = next.card;
          message = next.message;
          continue;
        }
      }

      // A question that is not a scope request nor a one-way door's last step is researched, not asked (ADR 0025).
      if (
        !asked &&
        (report.status === "needs_decision" || report.status === "research_request") &&
        !report.irreversible &&
        (report.scope ?? []).length === 0
      ) {
        const answered = await this.decide(project, card, sessionId, worktree, report);
        if (this.cancelledWhy(project, card)) return null;
        if (answered !== null) {
          message = withFacts(answered, await this.relatedFacts(project, card, worktree));
          continue;
        }
      }

      // Escalation: pause this card and wait for the user (decision 24).
      this.escalated.add(sessionId);
      const question = asked?.question ?? questionText(report);
      const event: EventName =
        report.status === "research_request" ? "card.research_request" : "card.needs_decision";
      await this.d.setCardStatus(project, card, "needs_decision");
      this.d.sessions.setState(sessionId, "waiting_user");
      this.d.notify(event, `${card.id} needs you`, question, `/p/${project.slug}/fang/${card.id}`);
      this.questions.set(sessionId, question);
      const reply = await new Promise<string>((resolve) => this.replyWaiters.set(sessionId, resolve));
      this.questions.delete(sessionId);
      if (/^cancel\b/i.test(reply.trim()) || this.cancelledWhy(project, card)) return null;
      await this.d.setCardStatus(project, card, "in_progress");
      card = this.current(project, card);
      message = withFacts(
        `${asked ? `${asked.context} ` : ""}The user answered: ${reply}`,
        await this.relatedFacts(project, card, worktree),
      );
    }
  }

  /**
   * Send a fang a message and wait for its turn, watching for a stall (HEART-66): a turn whose agent shows no progress
   * for `cards.stallMinutes` is interrupted and the fang is nudged once to continue; if it shows none for as long
   * again, the turn is given up and "stalled" returned. Only a running turn is watched: quota pauses, questions to the
   * user, CI and merges happen between turns and never count; nor does a turn waiting on a used-up quota window.
   */
  private async watchedTurn(
    project: Project,
    card: Card,
    sessionId: string,
    message: string,
  ): Promise<TurnResult | "stalled"> {
    const limitMs = this.d.settings.get().cards.stallMinutes * 60_000;
    const turn = this.d.sessions.send(sessionId, message, "heart");
    if (!(limitMs > 0)) return turn;
    const first = await this.untilStall(project, card, sessionId, turn, limitMs);
    if (first !== "stalled") return first;
    const minutes = this.d.settings.get().cards.stallMinutes;
    this.d.tell(
      project.slug,
      sessionId,
      `No progress for ${minutes} minutes: boros interrupts the turn and nudges the fang once.`,
    );
    await this.interruptStalled(project, sessionId);
    // The interrupted turn must end before the nudge is sent; a runtime that does not even answer an interrupt stalls.
    const interrupted = await this.untilStall(project, card, sessionId, turn, limitMs);
    if (interrupted === "stalled") return "stalled";
    if (this.cancelledWhy(project, card)) return interrupted;
    // It ended just as it was interrupted: what it said stands.
    if (!interrupted.isError && parseFangReport(interrupted.text)) return interrupted;
    const nudge = this.d.sessions.send(
      sessionId,
      `boros saw no progress from you for ${minutes} minutes and interrupted your turn. If a command hung (a watcher, a server, a prompt waiting for input), do not run it again that way. Continue the card from where you are, and finish with the boros-report block (blocked with why, if you cannot go on).`,
      "heart",
    );
    const after = await this.untilStall(project, card, sessionId, nudge, limitMs);
    if (after === "stalled") {
      await this.interruptStalled(project, sessionId);
      return "stalled";
    }
    return after;
  }

  /** Interrupt a stalled turn; a failed interrupt is told in the fang's chat (the stall handling goes on). */
  private async interruptStalled(project: Project, sessionId: string): Promise<void> {
    await this.d.sessions
      .interrupt(sessionId)
      .catch((e) =>
        this.d.tell(
          project.slug,
          sessionId,
          `boros could not interrupt the stalled turn: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /**
   * Wait for a turn, or until it shows no progress for `limitMs`, counted from the latest of its last progress and
   * the start of this wait. A card cancelled meanwhile ends the wait with an empty error turn: the caller sees the
   * cancellation.
   */
  private async untilStall(
    project: Project,
    card: Card,
    sessionId: string,
    turn: Promise<TurnResult>,
    limitMs: number,
  ): Promise<TurnResult | "stalled"> {
    const every = Math.max(10, Math.min(limitMs / 4, 30_000));
    const since = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      for (;;) {
        const tick = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), every);
        });
        const done = await Promise.race([turn, tick]);
        clearTimeout(timer);
        if (done) return done;
        if (this.cancelledWhy(project, card)) return { text: "", isError: true, costUsd: 0, tokens: 0 };
        const idle = this.d.sessions.idleMs(sessionId);
        if (idle !== null && Math.min(idle, Date.now() - since) >= limitMs) return "stalled";
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** The tokens this run may use: the card's budget, or what it was extended to if that is more. */
  private budgetOf(project: Project, card: Card): number {
    return Math.max(card.tokenBudget, this.active.get(`${project.slug}/${card.id}`)?.extendedTo ?? 0);
  }

  /**
   * Give a run that passed its budget another one, counted from what it has used, without asking anyone. Returns
   * false when the run already had its extension.
   */
  private extendBudget(project: Project, card: Card, sessionId: string, turn: { tokens: number }): boolean {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    if (!entry || entry.extendedTo !== null) return false;
    entry.extendedTo = turn.tokens + card.tokenBudget;
    const detail = `${card.id} used ${turn.tokens} tokens, past its budget: extended once, from ${card.tokenBudget} to ${entry.extendedTo} tokens. Another overrun blocks the card.`;
    this.d.tell(project.slug, sessionId, detail);
    this.d.budgetExtended?.(project, card, detail);
    return true;
  }

  /**
   * The second overrun: the report that blocks the card, with the cause and whatever the fang was asking, so the
   * retry knows both. A write scope the heart grants by itself is granted first: it costs nothing and the retry
   * starts with it.
   */
  private async overrun(
    project: Project,
    card: Card,
    sessionId: string,
    tokens: number,
    report: FangReport | null,
  ): Promise<FangReport> {
    if (report?.status === "needs_decision" && (report.scope ?? []).length > 0)
      await this.widen(project, card, sessionId, report, true);
    const cause = `Token budget exhausted twice (${tokens} tokens used, ${this.budgetOf(project, card)} allowed after its one extension).`;
    const last = !report
      ? ""
      : report.status === "write_request"
        ? `\n\nThe fang's write_request was not processed: ${report.summary}`
        : `\n\nThe fang was asking:\n${questionText(report)}`;
    return this.heartStop("budget_exhausted", {
      status: "blocked",
      summary: `${cause}${last}`,
      decisions: [],
      lessons: [],
      findings: report?.findings ?? [],
    });
  }

  /** Mark a blocked report the heart wrote itself with its own cause: it is not the fang reporting blocked. */
  private heartStop(cause: BlockCause, report: FangReport): FangReport {
    this.heartStops.set(report, cause);
    return report;
  }

  /**
   * Why a run that ended without done stops (ADR 0040): the cause of a stop the heart made itself (repeated agent
   * failures are a crash, a second budget overrun is budget_exhausted), otherwise the fang's own blocked report.
   */
  private blockCause(report: FangReport): BlockCause {
    return this.heartStops.get(report) ?? "fang_blocked";
  }

  /**
   * The judge answers a fang's question, given only the question, the card, the project and the user's swaps: never
   * the fang's transcript. Resolves with the message that resumes the fang, or null when only the user may answer.
   */
  private async decide(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const context = this.active.get(`${project.slug}/${card.id}`)?.research;
    if (!this.d.judge || !this.d.decisions || !context)
      return this.research(project, card, sessionId, worktree, report);
    const question: JudgeQuestion = {
      id: "q",
      text: report.question ?? report.summary,
      options: (report.options ?? []).filter((o) => o.trim() !== ""),
      recommended: report.recommendation,
      kind: report.kind,
    };
    this.d.tell(
      project.slug,
      sessionId,
      `The judge decides the fang's question instead of asking you: ${question.text.slice(0, 300)}`,
    );
    const [verdict] = await this.d.judge.judge({ project, card, risk: context.risk, questions: [question] });
    if (!verdict || verdict.verdict === "user") {
      this.d.tell(project.slug, sessionId, `Only you can answer this one: ${verdict?.why ?? "no verdict"}`);
      return null;
    }
    if (verdict.verdict === "deny") {
      const next = this.d.denials?.record(project.slug, card.id, true) ?? null;
      this.d.tell(project.slug, sessionId, `The judge denied the fang's request: ${verdict.why}`);
      if (next === "research") {
        this.d.tell(project.slug, sessionId, "Too many denials: this question goes to a research session.");
        return this.research(project, card, sessionId, worktree, report);
      }
      if (next === "split") {
        this.d.tell(
          project.slug,
          sessionId,
          "Too many denials again: the fang proposes a split of the card.",
        );
        return splitMessage(verdict.why);
      }
      return deniedMessage(verdict.why);
    }
    this.d.denials?.record(project.slug, card.id, false);
    if (verdict.verdict === "research") return this.research(project, card, sessionId, worktree, report);
    try {
      const decision = await this.d.decisions.recordJudged(project, card, question, verdict);
      this.d.tell(
        project.slug,
        sessionId,
        `The judge decided provisionally (${decision.id}, confidence ${decision.confidence}): ${decision.choice}`,
      );
      return judgedMessage(decision);
    } catch (e) {
      this.d.tell(
        project.slug,
        sessionId,
        `The judge's decision could not be stored, so it is researched: ${e instanceof Error ? e.message : String(e)}`,
      );
      return this.research(project, card, sessionId, worktree, report);
    }
  }

  /**
   * Have a research session answer a fang's question. Resolves with the message that resumes the fang, or null when
   * nothing could be decided and the user must be asked.
   */
  private async research(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const context = this.active.get(`${project.slug}/${card.id}`)?.research;
    if (!this.d.decisions || !context) return null;
    this.d.tell(
      project.slug,
      sessionId,
      `Researching the fang's question instead of asking you: ${(report.question ?? report.summary).slice(0, 300)}`,
    );
    try {
      const { decision, message } = await this.d.decisions.research({
        project,
        card,
        risk: context.risk,
        worktree,
        readDirs: context.readDirs,
        brief: context.brief,
        report,
      });
      this.d.tell(
        project.slug,
        sessionId,
        `Decided provisionally (${decision.id}, confidence ${decision.confidence}): ${decision.choice}`,
      );
      return message;
    } catch (e) {
      this.d.tell(
        project.slug,
        sessionId,
        `The research failed, so you are asked instead: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  /** The decisions of a fang's finished report become provisional links of its card; a failure never stops it. */
  private async recordDecisions(project: Project, card: Card, report: FangReport, sessionId: string) {
    if (report.status !== "done" || !this.d.decisions || report.decisions.length === 0) return;
    await this.d.decisions
      .recordReported(project, card, report.decisions)
      .catch((e) =>
        this.d.tell(
          project.slug,
          sessionId,
          `The card's decisions could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /**
   * A fang asked for a write in a protected path. Invalid requests go straight back to it; a prey copy that
   * would overwrite the project's changes becomes a question; the rest waits for the user's approval.
   */
  private async handleWrite(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<WriteStep> {
    const resume = (message: string, invalid = false): WriteStep => ({
      next: "resume",
      message: `${message}\nContinue the card and finish with the boros-report block.`,
      invalid,
    });
    const prepared = await prepareWrite({
      ask: report.write,
      project: project.slug,
      card,
      worktree,
      preyDir: this.d.preyDir,
    });
    if (prepared.outcome === "rejected")
      return resume(`Your write_request was rejected: ${prepared.reason}. Nothing was written.`, true);
    if (prepared.outcome === "conflict") {
      const diff =
        prepared.diff.length > MAX_DIFF ? `${prepared.diff.slice(0, MAX_DIFF)}\n[truncated]` : prepared.diff;
      const why = `Copying ${prepared.item} would overwrite files that differ from the previously adopted prey version: ${prepared.paths.join(", ")}.`;
      const details = `${why} Nothing was written.\n\n\`\`\`\`diff\n${diff}\n\`\`\`\``;
      this.d.tell(project.slug, sessionId, details);
      await this.d.backend.comment(project, card, `### boros needs a decision\n\n${details}`);
      return {
        next: "ask",
        question: `${why} The diff is in the card's chat and issue. How should the fang proceed?`,
        context: `Your write_request was not applied. ${why} Nothing was written.`,
      };
    }
    // A copy identical to the prey's current version needs no approval (ADR 0013): the prey is reviewed,
    // the heart read the files itself, and the card's pull request is reviewed and merged as usual.
    if (prepared.request.kind === "prey")
      return this.writeApproved(project, card, sessionId, worktree, prepared, resume, "The heart copied");
    return this.awaitWrite(project, card, sessionId, worktree, prepared, resume);
  }

  private async awaitWrite(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prepared: PreparedWrite,
    resume: (message: string) => WriteStep,
  ): Promise<WriteStep> {
    const { request } = prepared;
    const decided = new Promise<WriteDecision>((decide) =>
      this.writes.set(request.id, { request, sessionId, decide }),
    );
    const summary = `Write ${request.files.length} protected file(s), ${request.label}: ${request.files.map((f) => f.path).join(", ")}`;
    await this.d.setCardStatus(project, card, "needs_decision");
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(project.slug, sessionId, `${summary}\nWaiting for your approval in the approvals panel.`);
    this.d.notify(
      "card.needs_decision",
      `${card.id} needs your approval`,
      summary.slice(0, 200),
      `/p/${project.slug}/fang/${card.id}`,
    );
    const decision = await decided;

    if (decision.kind === "reply" && /^cancel\b/i.test(decision.text.trim())) return { next: "cancel" };
    await this.d.setCardStatus(project, card, "in_progress");
    if (decision.kind !== "approved") {
      this.escalated.add(sessionId);
      return resume(
        decision.kind === "rejected"
          ? "The user rejected your write_request. Nothing was written."
          : `The user did not approve your write_request. Nothing was written. The user answered: ${decision.text}`,
      );
    }
    return this.writeApproved(
      project,
      card,
      sessionId,
      worktree,
      prepared,
      resume,
      "The user approved your write_request. The heart wrote",
    );
  }

  private async writeApproved(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prepared: PreparedWrite,
    resume: (message: string) => WriteStep,
    done: string,
  ): Promise<WriteStep> {
    const { request } = prepared;
    try {
      const written = await applyWrite(
        worktree,
        prepared,
        request.item
          ? `chore(${card.id}): copy ${request.item} from the prey`
          : `chore(${card.id}): write protected files approved by the user`,
      );
      this.d.tell(project.slug, sessionId, `Wrote ${request.label}: ${written.join(", ")}`);
      return resume(`${done} and committed these files:\n${written.map((p) => `- ${p}`).join("\n")}`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.tell(project.slug, sessionId, `The write failed: ${why}`);
      return resume(`Writing your write_request failed: ${why}. Nothing was written.`);
    }
  }

  /**
   * One review, for rescues, adoptions and lessons cards: every finding as text, whatever its severity. Card runs
   * weigh findings by severity and evidence instead (reviewRound).
   */
  async review(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
  ): Promise<{ verdict: "approve" | "changes"; findings: string[] }> {
    const review = await this.chew(project, card, risk, worktree, base, brief);
    if (review.kind === "unread") return { verdict: "changes", findings: [review.text] };
    return { verdict: review.verdict.verdict, findings: review.verdict.findings.map(findingText) };
  }

  /** Run the reviewer; its verdict, or its text when the verdict block cannot be read. */
  private async chew(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    /** The fang whose work is reviewed: the review goes to another family than its AI's when one is eligible. */
    fangSession?: string,
  ): Promise<ChewReview> {
    // Fetched first: the reviewer cannot fetch, and judges the branch against what the default branch is now.
    const facts = await this.relatedFacts(project, card, worktree);
    const diff = await new Git(worktree).run("diff", `${base}...HEAD`);
    const spec: StartSession = {
      project: project.slug,
      kind: "chew",
      role: "chew",
      risk,
      title: `Review ${card.id}`,
      cardId: card.id,
      cwd: worktree,
      level: "investigator",
      instructions: this.d.instructions.chew(facts ? `${brief}\n\n${facts}` : brief, diff),
      readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
      skillDirs: [],
      allowWebSearch: false,
      avoidFamily: fangSession ? (this.d.sessions.route(fangSession)?.family ?? null) : null,
    };
    // A review the heart's restart cut short resumes, with what the reviewer had already read and found.
    const previous = this.resumable.interrupted("chew", project.slug, card.id, worktree);
    const chew = this.d.sessions.start(
      previous ? { ...spec, id: previous.session, resume: previous.runtimeSessionId } : spec,
    );
    this.resumable.remember("chew", project.slug, card.id, chew.id, worktree);
    try {
      const ask = "Review the change now. Finish with the boros-verdict block.";
      const reason = this.restarts.get(`${project.slug}/${card.id}`) ?? CRASH_REASON;
      let turn = await this.sendHeld(
        project,
        card,
        chew.id,
        previous ? chewRestartMessage(reason, await restartHead(worktree, null, base)) : ask,
      );
      if (turn.resumeRefused) {
        await this.d.backend
          .comment(project, card, freshSessionNote("chew", reason))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
        this.d.sessions.end(chew.id);
        this.d.sessions.start({ ...spec, id: chew.id });
        turn = await this.sendHeld(project, card, chew.id, ask);
      }
      // A reviewer that could not review at all hands the review to the next eligible AI (ADR 0031).
      while (turn.isError && turn.unavailable) {
        if (!(await this.failOver(project, card, chew.id, turn.unavailable))) break;
        turn = await this.d.sessions.send(chew.id, ask, "heart");
      }
      const reviewer = this.d.sessions.route(chew.id);
      if (reviewer?.sameFamily) {
        await this.d.backend
          .comment(project, card, sameFamilyComment(reviewer))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
      }
      const review = turn.text;
      let verdict = parseVerdict(review);
      if (!verdict) {
        turn = await this.sendHeld(project, card, chew.id, "Finish with the boros-verdict block.");
        verdict = parseVerdict(turn.text);
      }
      if (verdict) return { kind: "verdict", verdict, diff };
      // Never lose the review: its findings may be in the text even when the verdict block cannot be read.
      const text = review.trim().slice(0, 8_000);
      return {
        kind: "unread",
        text: text
          ? `The reviewer's verdict could not be read. Its review follows; address what it asks:\n${text}`
          : "The reviewer did not produce a verdict.",
      };
    } finally {
      this.d.sessions.end(chew.id);
      this.resumable.forget("chew", project.slug, card.id);
    }
  }

  /**
   * One review round of a card run (ADR 0048). Resolves with the findings that send the card back to its fang:
   * blocking ones that cite evidence or a rule and that the verifier confirmed. Nits and set-aside findings are posted
   * as one comment on the pull request; pre-existing problems become follow-up cards. An unreadable verdict still
   * goes to the fang as text, so no change merges unreviewed.
   */
  private async reviewRound(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    pr: number,
    fangId: string,
  ): Promise<string[]> {
    const review = await this.chew(project, card, risk, worktree, base, brief, fangId);
    if (review.kind === "unread") return [review.text];
    const sorted = triage(review.verdict.verdict, review.verdict.findings);
    const verified =
      sorted.blocking.length > 0
        ? confirmed(
            sorted.blocking,
            await this.verify(project, card, risk, worktree, brief, review.diff, sorted.blocking),
          )
        : { confirmed: [], rejected: [] };
    const followUps = followUpsOf(sorted.preExisting);
    if (followUps.filed.length > 0)
      await this.followUp(project, card, followUps.filed, fangId, worktree, base);
    const comment = reviewComment({
      nits: sorted.nits,
      unsupported: sorted.unsupported,
      rejected: verified.rejected,
      unfiled: followUps.unfiled,
    });
    if (comment)
      await this.d.backend
        .commentPullRequest(project, card, pr, comment)
        .catch((e: unknown) =>
          this.d.notify("heart.problem", `Could not comment on ${card.id}'s pull request`, errorText(e)),
        );
    const set = sorted.unsupported.length + verified.rejected.length;
    if (set > 0)
      this.d.tell(
        project.slug,
        fangId,
        `Set aside ${set} review finding(s): ${sorted.unsupported.length} without evidence or a rule, ${verified.rejected.length} the verifier did not confirm. They are on the pull request.`,
      );
    return verified.confirmed.map(findingWithEvidence);
  }

  /**
   * The verifier (brain/protocols/verify.md): a fresh session that checks each blocking finding against the code.
   * Null when it fails or its answer cannot be read: the caller then sends every finding on.
   */
  private async verify(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    brief: string,
    diff: string,
    findings: ReviewFinding[],
  ): Promise<Verification | null> {
    let id: string | null = null;
    try {
      const session = this.d.sessions.start({
        project: project.slug,
        kind: "chew",
        role: "chew",
        risk,
        title: `Verify the review of ${card.id}`,
        cardId: card.id,
        cwd: worktree,
        level: "investigator",
        instructions: this.d.instructions.verify(brief, diff, verifierList(findings)),
        readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
        skillDirs: [],
        allowWebSearch: false,
      });
      id = session.id;
      const turn = await this.d.sessions.send(
        session.id,
        "Verify the findings now. Finish with the boros-verification block.",
        "heart",
      );
      return turn.isError ? null : parseVerification(turn.text);
    } catch (e) {
      this.d.notify("heart.problem", `The review verifier of ${card.id} failed`, errorText(e));
      return null;
    } finally {
      if (id) this.d.sessions.end(id);
    }
  }

  /** The other cards running in the project, with their write scopes as leased now (widenings included). */
  private runningScopes(project: Project, card: Card): RunningScope[] {
    return this.d.db
      .all<{ card_id: string; scopes: string }>(
        "SELECT card_id, scopes FROM leases WHERE project = ? AND card_id != ?",
        project.slug,
        card.id,
      )
      .map((row) => {
        let scopes: Scope[];
        try {
          const parsed = LeaseScopes.safeParse(JSON.parse(row.scopes));
          // An unreadable lease is taken to cover its whole repository: a false overlap only asks the judge.
          scopes = parsed.success ? parsed.data : [{ repo: card.repo, glob: "**" }];
        } catch {
          // Not JSON: covered the same way as an unreadable lease.
          scopes = [{ repo: card.repo, glob: "**" }];
        }
        return { card: row.card_id, scopes };
      });
  }

  /** Widen the card's write scope, remembering the scope it had before its first widening. */
  private async grantScope(project: Project, card: Card, paths: string[], comment: string[]): Promise<Card> {
    if (!this.d.widenScope) return card;
    const key = originalScopeKey(project.slug, card.id);
    if (this.d.db.kvGet(key) === null) this.d.db.kvSet(key, JSON.stringify(card.writeScope));
    const widened = await this.d.widenScope(project, card, paths, comment.join("\n"));
    this.amend(project.slug, widened);
    return this.current(project, widened);
  }

  /**
   * A fang asked to widen its write scope. Paths inside the repository that match no protected pattern and no
   * running card's scope are granted at once, with the fang's justification on the card's issue; anything else is
   * decided by the judge, or by the user's tap once the judge denied the card's widenings SCOPE_DENIALS times.
   * Resolves with the card and the message that resumes the fang, null if the card was cancelled, or undefined when
   * the request names no path at all, or `onlyFree` is set and the heart may not grant it by itself.
   */
  private async widen(
    project: Project,
    card: Card,
    sessionId: string,
    report: FangReport,
    onlyFree = false,
  ): Promise<{ card: Card; message: string } | null | undefined> {
    if (!this.d.widenScope) return undefined;
    const paths = classifyWidening(report.scope, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(this.d.settings.get(), project.slug),
      running: this.runningScopes(project, card),
    });
    if (paths.length === 0) return undefined;
    const why = (report.question ?? report.summary).trim();
    const list = paths.map((p) => p.path).join(", ");
    if (paths.every(isFree)) {
      const widened = await this.grantScope(
        project,
        card,
        paths.map((p) => p.path),
        [
          "### Write scope widened (inside the repository, granted by the heart)",
          "",
          `Added: ${list}`,
          "",
          `**The fang's justification:** ${why}`,
        ],
      );
      this.d.tell(
        project.slug,
        sessionId,
        `Widened ${card.id}'s write scope with ${list}: inside the repository, no protected path, no running card's scope.`,
      );
      return {
        card: widened,
        message: `Your write scope now also includes: ${list}. Continue the card and finish with the boros-report block.`,
      };
    }
    if (onlyFree) return undefined;
    const denied = this.d.denials?.scopeDenials(project.slug, card.id) ?? 0;
    if (this.d.judge && denied < SCOPE_DENIALS) return this.judgeScope(project, card, sessionId, paths, why);
    if (this.d.judge)
      this.d.tell(
        project.slug,
        sessionId,
        `The judge denied ${denied} widenings of ${card.id}'s write scope: this one waits for your tap.`,
      );
    return this.askUserScope(project, card, sessionId, paths, why);
  }

  /** The user's tap decides a widening; paths that can never be in a write scope are refused first. */
  private async askUserScope(
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const never = paths.filter((p) => p.outside !== null).map(wideningReason);
    const refused =
      never.length > 0 ? `These paths can never be in your write scope: ${never.join("; ")}. ` : "";
    if (grantable.length === 0)
      return {
        card,
        message: `${refused}Finish the card within your write scope, or report blocked if you cannot. Continue the card and finish with the boros-report block.`,
      };
    const next = await this.askScope(project, card, sessionId, grantable, why);
    return next && refused ? { ...next, message: `${refused}${next.message}` } : next;
  }

  /**
   * The judge decides a widening the heart may not grant by itself: grant it, hand the change to the running card
   * whose scope it overlaps, leave it to a follow-up card, or deny it.
   */
  private async judgeScope(
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const judge = this.d.judge;
    const risk = this.active.get(`${project.slug}/${card.id}`)?.research?.risk ?? card.risk;
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const asked = paths.map((p) => p.path);
    const overlapping = [...new Set(paths.flatMap((p) => p.overlaps))];
    const grant =
      grantable.length > 0 ? `Grant: add ${grantable.join(", ")} to ${card.id}'s write scope` : null;
    const handTo = overlapping.map((id) => ({
      id,
      option: `Hand the change to ${id}: ${card.id} finishes without it`,
    }));
    const followUp = `Leave it to a follow-up card: ${card.id} finishes without it and reports it as a finding`;
    const options = [...(grant ? [grant] : []), ...handTo.map((h) => h.option), followUp];
    const question: JudgeQuestion = {
      id: "q",
      text: [
        `The fang of ${card.id} asks to widen its write scope with: ${asked.join(", ")}.`,
        `Its justification: ${why}`,
        "",
        "The heart did not grant it by itself:",
        ...paths.map((p) => `- ${wideningReason(p)}`),
        "",
        "Grant it, hand the change to the running card whose write scope it overlaps, leave it to a follow-up card, or deny it. A path outside the repository is never granted.",
      ].join("\n"),
      options,
      kind: "write-scope",
    };
    this.d.tell(
      project.slug,
      sessionId,
      `The judge decides ${card.id}'s request to widen its write scope with ${asked.join(", ")}.`,
    );
    const [verdict] = judge ? await judge.judge({ project, card, risk, questions: [question] }) : [];
    if (!verdict || verdict.verdict === "user" || verdict.verdict === "research") {
      this.d.tell(
        project.slug,
        sessionId,
        `The judge left this widening to you: ${verdict?.why || "no verdict"}`,
      );
      return this.askUserScope(project, card, sessionId, paths, why);
    }
    const finish = "Continue the card and finish with the boros-report block.";
    if (verdict.verdict === "deny") {
      const n = this.d.denials?.recordScopeDenial(project.slug, card.id) ?? 0;
      this.d.tell(project.slug, sessionId, `The judge denied the widening: ${verdict.why}`);
      const next =
        n >= SCOPE_DENIALS ? " Another widening you ask for on this card waits for the user's tap." : "";
      return { card, message: `${deniedMessage(verdict.why)}${next}` };
    }
    if (this.d.decisions)
      await this.d.decisions
        .recordJudged(project, card, question, verdict)
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The judge's decision on the widening could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
    const chosen = chosenOption(verdict.choice, options);
    if (grant && chosen === grant) {
      const widened = await this.grantScope(project, card, grantable, [
        "### Write scope widened (decided by the judge)",
        "",
        `Added: ${grantable.join(", ")}`,
        "",
        `**The fang's justification:** ${why}`,
        "",
        `**The judge:** ${verdict.rationale}`,
      ]);
      this.d.tell(
        project.slug,
        sessionId,
        `The judge widened ${card.id}'s write scope with ${grantable.join(", ")}.`,
      );
      const never = paths.filter((p) => p.outside !== null).map(wideningReason);
      return {
        card: widened,
        message: `boros's judge granted it: your write scope now also includes: ${grantable.join(", ")}.${never.length > 0 ? ` Never granted: ${never.join("; ")}.` : ""} ${finish}`,
      };
    }
    const hand = handTo.find((h) => h.option === chosen);
    const other = hand
      ? (this.active.get(`${project.slug}/${hand.id}`)?.card ??
        (
          await this.d.backend.listCards(project).catch((e): Card[] => {
            this.d.tell(
              project.slug,
              sessionId,
              `${hand.id} could not be read, so the change goes to a follow-up card: ${e instanceof Error ? e.message : String(e)}`,
            );
            return [];
          })
        ).find((c) => c.id === hand.id))
      : undefined;
    if (hand && other) {
      await this.d.backend
        .comment(
          project,
          other,
          [
            `### A change handed over from ${card.id}`,
            "",
            `${card.id}'s fang needed to change ${asked.join(", ")}, inside this card's write scope. The judge handed the change to this card.`,
            "",
            `**${card.id}'s justification:** ${why}`,
            "",
            `**The judge:** ${verdict.rationale}`,
          ].join("\n"),
        )
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The handover could not be posted on ${hand.id}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      this.d.tell(project.slug, sessionId, `The judge handed the change to ${hand.id}.`);
      return {
        card,
        message: `boros's judge handed this change to ${hand.id}, a running card whose write scope covers it: do not change ${asked.join(", ")}. Finish the card within your write scope without it. Why: ${verdict.rationale} ${finish}`,
      };
    }
    this.d.tell(project.slug, sessionId, "The judge left the change to a follow-up card.");
    return {
      card,
      message: `boros's judge left this change to a follow-up card: do not change ${asked.join(", ")}. Finish the card within your write scope and list the change in your report's findings, one entry per file, so it becomes a card of its own. Why: ${verdict.rationale} ${finish}`,
    };
  }

  /**
   * The files a widened card changed outside the write scope it started with, for the reviewer, who must comment on
   * each. Empty when the card was never widened or changed nothing outside it.
   */
  private async widenedFiles(project: Project, card: Card, worktree: string, base: string): Promise<string> {
    const raw = this.d.db.kvGet(originalScopeKey(project.slug, card.id));
    if (raw === null) return "";
    let original: string[];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
      if (!parsed.success) return "";
      original = parsed.data;
    } catch {
      // Not JSON: the heart wrote it, so this never happens; the review simply goes without the list.
      return "";
    }
    const inOriginal = scopeMatcher({ repo: card.repo, writeScope: original });
    const files = (await new Git(worktree).changedFiles(base)).filter(
      (f) => !inOriginal(f) && f !== LESSONS_FILE,
    );
    if (files.length === 0) return "";
    return [
      "## Files outside the card's original write scope",
      `The write scope was widened while the card ran (original scope: ${original.join(", ") || "none"}). Your review must comment on each of these files: why the card had to change it, and whether the change belongs in this card.`,
      ...files.map((f) => `- ${f}`),
    ].join("\n");
  }

  /**
   * Ask the user, with a tap in the chat, to add paths to the card's write scope. Approved, the card's scope (and
   * issue) grows; refused or answered in the chat, it stays as it was and the fang is told why. Null if cancelled.
   */
  private async askScope(
    project: Project,
    card: Card,
    sessionId: string,
    paths: string[],
    question: string,
  ): Promise<{ card: Card; message: string } | null> {
    const id = randomUUID();
    const decided = new Promise<WriteDecision>((decide) =>
      this.scopes.set(id, { id, project: project.slug, card: card.id, paths, question, sessionId, decide }),
    );
    await this.d.setCardStatus(project, card, "needs_decision");
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(
      project.slug,
      sessionId,
      `Asks to widen ${card.id}'s write scope with: ${paths.join(", ")}. Confirm or reject it in the boros chat.`,
    );
    this.d.notify(
      "card.needs_decision",
      `${card.id} asks for a wider write scope`,
      `${question}\nAdd to the write scope: ${paths.join(", ")}\nConfirm or reject.`,
      `/p/${project.slug}`,
    );
    const decision = await decided;
    if (
      (decision.kind === "reply" && /^cancel\b/i.test(decision.text.trim())) ||
      this.cancelledWhy(project, card)
    )
      return null;
    await this.d.setCardStatus(project, card, "in_progress");
    const finish = "Continue the card and finish with the boros-report block.";
    if (decision.kind === "approved" && this.d.widenScope) {
      const widened = await this.grantScope(project, card, paths, [
        "### Write scope widened (approved by the user)",
        "",
        `Added: ${paths.join(", ")}`,
        "",
        `**The fang's justification:** ${question}`,
      ]);
      return {
        card: widened,
        message: `The user approved: your write scope now also includes: ${paths.join(", ")}. ${finish}`,
      };
    }
    this.escalated.add(sessionId);
    const answered = decision.kind === "reply" ? ` The user answered: ${decision.text}.` : "";
    return {
      card,
      message:
        decision.kind === "reply"
          ? `Your write scope was not widened: only the user's tap in the boros chat widens it.${answered} Finish within your scope, or ask again with "scope" if you still need it. ${finish}`
          : `The user did not widen your write scope. Finish the card within it, or report blocked if you cannot. ${finish}`,
    };
  }

  /**
   * Hold a run that failed because boros is offline (FIX-77): its card stays in progress, its worktree and its fang's
   * session are kept for its next run, which resumes them once the connection returns (also after a restart). False
   * when the error is anything else.
   */
  private async holdOffline(project: Project, card: Card, e: unknown): Promise<boolean> {
    const c = this.d.connectivity;
    if (!c) return false;
    if (!(e instanceof HeldOffline) && (await c.failed(e)) !== "offline") return false;
    const key = `${project.slug}/${card.id}`;
    c.hold(project.slug, card.id);
    this.resumable.setReason(project.slug, card.id, OFFLINE_REASON);
    this.d.db.kvSet(`interrupted:${key}`, "1");
    const fang = this.active.get(key)?.fang ?? null;
    if (fang) {
      this.d.tell(project.slug, fang, HELD_NOTE);
      this.d.sessions.end(fang);
    }
    return true;
  }

  /**
   * Send the heart's message to a session; a turn that fails because boros is offline is held until the connection
   * returns and sent again (FIX-77), never taken as the agent's answer. A cancelled card returns the failed turn.
   */
  private async sendHeld(project: Project, card: Card, sessionId: string, text: string): Promise<TurnResult> {
    for (;;) {
      const turn = await this.d.sessions.send(sessionId, text, "heart");
      if (!turn.isError || turn.quota || turn.resumeRefused || !this.d.connectivity) return turn;
      if ((await this.d.connectivity.failed(turn.text)) !== "offline") return turn;
      if (!(await this.waitOnline(project, card, sessionId))) return turn;
    }
  }

  /**
   * Hold the card in its turn until boros is online again (FIX-77), its session waiting as it is; a restart meanwhile
   * resumes it from the held list. Returns false if the card was cancelled meanwhile; throws HeldOffline when the
   * session ended and cannot wait here.
   */
  private async waitOnline(project: Project, card: Card, sessionId: string): Promise<boolean> {
    const c = this.d.connectivity;
    if (!c) return true;
    if (this.d.sessions.get(sessionId)?.state === "ended") throw new HeldOffline();
    const key = `${project.slug}/${card.id}`;
    c.hold(project.slug, card.id);
    this.resumable.setReason(project.slug, card.id, OFFLINE_REASON);
    this.d.tell(project.slug, sessionId, HELD_NOTE);
    await new Promise<void>((resolve) => {
      this.pauses.set(key, { project: project.slug, runtime: null, window: "session", wake: resolve });
      void c.waitOnline().then(resolve);
    });
    this.pauses.delete(key);
    c.release(project.slug, card.id);
    this.resumable.takeReason(project.slug, card.id);
    if (this.cancelledWhy(project, card)) return false;
    if (this.d.sessions.get(sessionId)?.state === "ended") throw new HeldOffline();
    this.d.tell(
      project.slug,
      sessionId,
      "Resumed: the connection is back; boros sends its last message again.",
    );
    return true;
  }

  /** A paused card's turn was accepted again: say so, and let everything waiting on that window resume. */
  private quotaBack(project: Project, sessionId: string, paused: { window: QuotaWindow; since: Date }): void {
    this.d.tell(project.slug, sessionId, `Resumed: the runtime accepts work again.`);
    const runtime = this.d.sessions.get(sessionId)?.runtime;
    if (runtime) this.d.quotaRestored?.(runtime, paused.window, paused.since);
  }

  /**
   * Move a card's session to the next eligible AI after an availability failure (ADR 0031), and say so on the card's
   * issue and in the session's chat. Null when no other AI is awake: the caller handles the failure as before.
   */
  private async failOver(
    project: Project,
    card: Card,
    sessionId: string,
    unavailable: Unavailable,
  ): Promise<FailOver | null> {
    const switched = this.d.sessions.failOver(sessionId, unavailable);
    if (!switched) return null;
    const kind = this.d.sessions.get(sessionId)?.kind === "chew" ? "chew" : "fang";
    const comment = switchedComment(kind, switched);
    this.d.tell(project.slug, sessionId, comment.replace(/^### /, ""));
    await this.d.backend
      .comment(project, card, comment)
      .catch((e: unknown) => this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)));
    return switched;
  }

  /**
   * Pause the card until the runtime's quota resets, or until the next retry (`feast.quotaRetryMinutes`) in case the
   * provider reset it early, whichever comes first; a reset seen in a provider reading or the user's resume wakes it
   * sooner. Only the first pause of a refusal is notified. Returns false if it was cancelled meanwhile.
   */
  private async waitForQuota(
    project: Project,
    card: Card,
    sessionId: string,
    quota: { window: "session" | "weekly"; resetsAt: string | null },
    first: boolean,
  ): Promise<boolean> {
    const retry = this.d.settings.get().feast.quotaRetryMinutes * 60_000;
    const resets = quota.resetsAt ? Date.parse(quota.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - Date.now()) + (this.d.quotaMarginMs ?? 60_000)
      : retry;
    const wait = Math.min(untilReset, retry);
    const window: QuotaWindow = quota.window === "weekly" ? "weekly" : "session";
    if (first) {
      const time = (ms: number) =>
        new Date(Date.now() + ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      const at = time(untilReset);
      const every = `boros tries again every ${this.d.settings.get().feast.quotaRetryMinutes} minutes in case it resets early`;
      this.d.notify(
        "card.handoff",
        `${card.id} paused until ${at}`,
        `The runtime's ${window} quota is used up. The card continues by itself when it resets; ${every}.`,
        `/p/${project.slug}/board`,
      );
      this.d.tell(
        project.slug,
        sessionId,
        `Paused: the runtime's ${window} quota is used up. The card continues by itself at ${at}; ${every}.`,
      );
    }
    const key = `${project.slug}/${card.id}`;
    const runtime = this.d.sessions.get(sessionId)?.runtime ?? null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, wait);
      timer.unref?.();
      this.pauses.set(key, {
        project: project.slug,
        runtime,
        window,
        wake: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
    this.pauses.delete(key);
    return !this.cancelledWhy(project, card);
  }

  /**
   * File findings (a fang report's, or a review's pre-existing ones) as cards, deduplicated against the open cards by
   * `sessionId`'s fang; resolves with the ids of the cards that track them.
   */
  private async followUp(
    project: Project,
    card: Card,
    reported: unknown[],
    sessionId: string,
    worktree: string,
    base: string,
    blocks: BugBlocks = "none",
  ): Promise<string[]> {
    const parsed = reported.flatMap((f) => {
      const r = Finding.safeParse(f);
      return r.success ? [r.data] : [];
    });
    if (parsed.length === 0 || !this.d.followUps) return [];
    // A file that changed on main since this card's branch started may be fixed already (a retried card's branch is
    // older than main): never open a card for it.
    const wt = new Git(worktree);
    const fork = await wt.tryRun("merge-base", "HEAD", base);
    const findings: Finding[] = [];
    const stale: string[] = [];
    for (const f of parsed) {
      const changed = fork.ok && !(await wt.tryRun("diff", "--quiet", fork.out, base, "--", f.path)).ok;
      if (changed) stale.push(f.path);
      else findings.push(f);
    }
    if (stale.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `No follow-up card for ${stale.map((p) => `${p} changed on main since this card started`).join("; ")}: it may be fixed already.`,
      );
    if (findings.length === 0) return [];
    // A failure here must never stop the card that found the problem.
    const judged = await this.judgeDuplicates(project, card, findings, sessionId).catch(() => findings);
    return this.d.followUps(project, card, judged, sessionId, blocks).catch((e) => {
      this.d.tell(
        project.slug,
        sessionId,
        `Could not file the findings as cards: ${e instanceof Error ? e.message : String(e)}`,
      );
      return [];
    });
  }

  /**
   * A bug the fang reported mid-run: filed at once (deduplicated against the open cards). One that blocks this card
   * or every card parks it, keeping its work, until the cards tracking the bug end. Resolves with the message that
   * resumes the fang, or null when the card was cancelled meanwhile.
   */
  private async reportBug(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const blocks = report.blocks ?? "none";
    const base = await baseOf(worktree);
    const filed = await this.followUp(project, card, report.findings, sessionId, worktree, base, blocks);
    const finish = "Continue the card and finish with the boros-report block.";
    if (filed.length === 0) {
      if (blocks === "none")
        return `boros filed no card for what you reported (the chat says why). ${finish}`;
      // Nothing to wait for (the file changed on the default branch, or no finding was valid): bring the branch up to
      // date, in case the fix is there already.
      return `boros filed no card for what you reported (the chat says why). ${await this.catchUp(worktree, [])} If the bug still stops you, report blocked. ${finish}`;
    }
    if (blocks === "none")
      return `boros filed ${filed.join(", ")} for what you reported: it runs after this card merges. ${finish}`;
    const why = `its fang found a bug that blocks ${blocks === "everything" ? "every card" : "it"}, filed as ${filed.join(", ")}`;
    const blocked = await this.park(project, card, sessionId, worktree, filed, why);
    if (!blocked) return null;
    const stuck =
      blocked.length > 0
        ? `${blockedNote(blocked)} If the bug still stops you, report blocked and say so.`
        : "";
    return `${await this.catchUp(worktree, filed)}${stuck} ${finish}`;
  }

  /** Take the pause a critical fix asked of this card, if any. */
  private takePause(project: Project, card: Card): string[] | null {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    const waitFor = entry?.pauseFor ?? null;
    if (entry) entry.pauseFor = null;
    return waitFor;
  }

  /**
   * Keep the card's work on its branch, free its agent slot and wait until every card in `waitFor` has ended. A
   * restart meanwhile puts the card back in Ready, and its next run continues on that branch. Returns the awaited
   * cards that ended blocked, or null if the card was cancelled meanwhile.
   */
  private async park(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    waitFor: string[],
    why: string,
  ): Promise<string[] | null> {
    const key = `${project.slug}/${card.id}`;
    const list = waitFor.join(", ");
    await this.keepWork(worktree, `wip(${card.id}): kept while waiting for ${list}`).catch((e) =>
      this.d.tell(
        project.slug,
        sessionId,
        `Uncommitted work could not be kept: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
    const earlier = this.retryOf(project.slug, card.id);
    this.saveRetry(project.slug, card.id, {
      reason: `It was paused: ${why}.`,
      blocked: `paused until ${list} ended`,
      found: true,
      branch: this.branchOf(project.slug, card),
    });
    this.d.tell(
      project.slug,
      sessionId,
      `Paused until ${list} ended: ${why}. Its work is kept on its branch and its agent slot is free; it continues by itself.`,
    );
    await this.d.backend
      .comment(
        project,
        card,
        `### boros paused this card

It waits for ${list}: ${why}. Its work is kept on its branch and its agent slot is free meanwhile; it continues by itself when ${list} ended.`,
      )
      .catch(() => {});
    this.d.notify(
      "card.handoff",
      `${card.id} paused for ${list}`,
      why.slice(0, 200),
      `/p/${project.slug}/board`,
    );
    this.d.sessions.setState(sessionId, "basked");
    const blocked = await new Promise<string[]>((resolve) => {
      this.parked.set(key, { project: project.slug, card: card.id, waitFor, wake: resolve });
      this.d.slotFreed?.();
    });
    this.saveRetry(project.slug, card.id, earlier);
    if (this.cancelledWhy(project, card)) return null;
    this.d.tell(
      project.slug,
      sessionId,
      blocked.length > 0
        ? `Resumed: ${list} ended, but ${blocked.join(", ")} ended blocked.`
        : `Resumed: ${list} ended.`,
    );
    return blocked;
  }

  /**
   * Merge the default branch into the card's branch after the cards it waited for ended, so the fang has their
   * fixes. A merge rather than a rebase: a branch with a pull request is pushed without force. Returns what to tell it.
   */
  private async catchUp(worktree: string, ended: string[]): Promise<string> {
    const wt = new Git(worktree);
    const base = await baseOf(worktree);
    const done = ended.length > 0 ? `${ended.join(", ")} ended. ` : "";
    const merged = await wt.tryRun("merge", "--no-edit", base);
    if (merged.ok) return `${done}Your branch now has the latest ${base} merged in.`;
    await wt.tryRun("merge", "--abort");
    return `${done}Your branch could not take the latest ${base} (it conflicts): the fix is not in your worktree yet.`;
  }

  /**
   * Ask the fang that found the problems whether each one repeats an open card. It read the code, so it can tell the
   * same problem in other words; the list is read now, since cards open while it works. Without a valid answer the
   * findings go on unjudged (the heart then compares titles).
   */
  private async judgeDuplicates(
    project: Project,
    card: Card,
    findings: Finding[],
    sessionId: string,
  ): Promise<FollowUp[]> {
    const open = (await this.d.backend.listCards(project)).filter(
      (c) => c.id !== card.id && c.status !== "done" && c.status !== "cancelled",
    );
    if (open.length === 0) return findings;
    const cards = open
      .map(
        (c) =>
          `- ${c.id} ${c.title} (${c.writeScope.join(", ") || "no write scope yet"})${c.acceptance[0] ? `: ${c.acceptance[0]}` : ""}`,
      )
      .join("\n");
    const listed = findings.map((f, i) => `${i + 1}. ${f.title} (${f.path}): ${f.detail}`).join("\n");
    const turn = await this.d.sessions.send(
      sessionId,
      [
        "Before boros files your findings as cards, check them against the cards already open in this project. A finding",
        "repeats a card when it is the same problem, however differently worded or in whichever file. Answer only with",
        "a boros-duplicates block, one entry per finding, duplicateOf null when it is new:",
        "",
        "```boros-duplicates",
        '{"findings": [{"finding": 1, "duplicateOf": "FIX-3"}, {"finding": 2, "duplicateOf": null}]}',
        "```",
        "",
        `Open cards:\n${cards}`,
        "",
        `Your findings:\n${listed}`,
      ].join("\n"),
      "heart",
    );
    const judgement = turn.isError ? null : parseDuplicates(turn.text);
    if (!judgement) return findings;
    const ids = new Set(open.map((c) => c.id));
    return findings.map((f, i) => {
      const dup = judgement.findings.find((j) => j.finding === i + 1)?.duplicateOf;
      return dup && ids.has(dup) ? { ...f, duplicateOf: dup } : f;
    });
  }

  /** The card was cancelled (by the user, or by the head with the user's confirmation). */
  private async cancelled(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
  ): Promise<Outcome> {
    const why = this.cancelledWhy(project, card) ?? "The user cancelled it.";
    // Keep the fang's work on its branch: the worktree is removed next.
    const kept = await new Git(worktree).commitAll(`wip(${card.id}): cancelled`).catch(() => false);
    this.saveRetry(project.slug, card.id, null);
    this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
    await this.d.setCardStatus(project, card, "cancelled");
    await this.d.backend.comment(
      project,
      card,
      `### boros cancelled this card\n\n${why}${kept ? `\n\nUnfinished work was kept on branch \`${this.branchOf(project.slug, card)}\`.` : ""}`,
    );
    this.d.tell(project.slug, sessionId, `Card cancelled: ${why}`);
    this.d.sessions.end(sessionId);
    return "cancelled";
  }

  /**
   * What follows a stop for `cause` (ADR 0040): an automatic retry with backoff while the cause has attempts left,
   * otherwise the digest. Stored at once, so a pending retry survives a restart; null without a recovery store.
   */
  private planRecovery(project: Project, card: Card, cause: BlockCause, why: string): RecoveryPlan | null {
    const store = this.d.recovery;
    if (!store) return null;
    const plan = store.plan(project.slug, card.id, cause);
    store.record(project.slug, card.id, cause, why, plan);
    return plan;
  }

  /**
   * A card stopped for files outside its write scope is retried only when every path could have been granted to a
   * fang's widening request without asking (HEART-27): inside the repository, no protected path, no running card's
   * scope. The scope is widened on the issue first; otherwise the card goes to the digest.
   */
  private async planScopeRecovery(
    project: Project,
    card: Card,
    outside: string[],
    why: string,
  ): Promise<RecoveryPlan | null> {
    const store = this.d.recovery;
    if (!store) return null;
    const plan = store.plan(project.slug, card.id, "out_of_scope");
    if (plan.kind === "digest" || !this.d.widenScope) {
      const final: RecoveryPlan =
        plan.kind === "digest" ? plan : { kind: "digest", why: "this heart cannot widen a write scope" };
      store.record(project.slug, card.id, "out_of_scope", why, final);
      return final;
    }
    const paths = classifyWidening(outside, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(this.d.settings.get(), project.slug),
      running: this.runningScopes(project, card),
    });
    const kept = paths.filter((p) => !isFree(p));
    if (paths.length === 0 || kept.length > 0) {
      const final: RecoveryPlan = {
        kind: "digest",
        why: `the scope cannot be widened without asking: ${kept.map(wideningReason).join("; ") || "no path to add"}`,
      };
      store.record(project.slug, card.id, "out_of_scope", why, final);
      return final;
    }
    const list = paths.map((p) => p.path).join(", ");
    await this.grantScope(
      project,
      card,
      paths.map((p) => p.path),
      [
        "### Write scope widened (inside the repository, granted by the heart)",
        "",
        `Added: ${list}`,
        "",
        "**Why:** the card's run changed these files outside the write scope; every one is inside the repository, matches no protected path and no running card's scope, so the card is retried with them (ADR 0040).",
      ],
    );
    store.record(project.slug, card.id, "out_of_scope", why, plan);
    return plan;
  }

  /**
   * Bring a retried card's branch onto the current default branch. Conflicts the rebase leaves are resolved by the
   * fang following the conflict protocol; the heart then finishes the rebase. `report` is the fang's resolution, null
   * when there was nothing to resolve.
   */
  private async rebaseRetry(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    base: string,
    defaultBranch: string,
  ): Promise<
    | { kind: "rebased"; moved: boolean; report: FangReport | null }
    | { kind: "stopped"; why: string }
    | { kind: "cancelled" }
  > {
    const wt = new Git(worktree);
    let step: { moved: boolean; conflicts: string[] };
    try {
      step = await rebaseOnto(wt, base, pullRequestTitle(card));
    } catch (e) {
      return { kind: "stopped", why: `Rebasing onto ${defaultBranch} failed: ${errorText(e)}` };
    }
    if (step.conflicts.length === 0) return { kind: "rebased", moved: step.moved, report: null };
    // Lockfiles are regenerated by their package manager, never resolved by hand (FIX-87).
    const lock = await regenerateLockfiles(wt, worktree, step.conflicts, this.d.lockfileExec);
    if (lock.regenerated.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `Regenerated ${lock.regenerated.join(", ")} with the package manager.`,
      );
    const conflicts = lock.left;
    if (conflicts.length === 0) {
      const left = await finishRebase(wt, worktree, lock.regenerated);
      if (left.length === 0) return { kind: "rebased", moved: true, report: null };
      await abortRebase(wt);
      return {
        kind: "stopped",
        why: `Conflicts with ${defaultBranch} remain after regenerating ${lock.regenerated.join(", ")}: ${left.join(", ")}`,
      };
    }
    const report = await this.converse(
      project,
      card,
      sessionId,
      worktree,
      [
        `boros squashed this card's branch into one commit and is rebasing it onto \`${defaultBranch}\`. The rebase stopped with conflicts in:`,
        ...conflicts.map((f) => `- ${f}`),
        ...(lock.regenerated.length > 0
          ? [
              "",
              `boros already regenerated ${lock.regenerated.join(", ")} with the package manager: leave it as it is.`,
            ]
          : []),
        ...(lock.failures.length > 0
          ? [
              "",
              "Regenerating these lockfiles failed; run the package manager yourself:",
              ...lock.failures.map((f) => `- ${f}`),
            ]
          : []),
        "",
        "Resolve every conflict following the conflict protocol in your instructions: keep both sides' intent, remove every conflict marker, and run the project's checks. Do not run git rebase, commit or push: boros finishes the rebase. Finish with the boros-report block (status done, or blocked with why).",
      ].join("\n"),
    );
    if (!report || this.cancelledWhy(project, card)) {
      await abortRebase(wt);
      return { kind: "cancelled" };
    }
    if (report.status !== "done") {
      await abortRebase(wt);
      return {
        kind: "stopped",
        why: `The conflicts with ${defaultBranch} were not resolved: ${report.summary}`,
      };
    }
    const left = await finishRebase(wt, worktree, conflicts);
    if (left.length > 0) {
      await abortRebase(wt);
      return {
        kind: "stopped",
        why: `Conflicts with ${defaultBranch} remain after the fang's resolution in: ${left.join(", ")}`,
      };
    }
    return { kind: "rebased", moved: true, report };
  }

  private async stop(
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    why: string,
    cause: BlockCause,
    outside: string[] = [],
    /** More for the issue comment only, such as a log: too long for the reason. */
    appendix = "",
  ): Promise<Outcome> {
    // Keep the fang's work on its branch for a retry: the worktree is removed next.
    await this.keepWork(worktree, `wip(${card.id}): blocked`).catch((e) =>
      this.d.tell(
        project.slug,
        sessionId,
        `Uncommitted work could not be kept: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
    // Before the status changes: from then on a new retry may be recorded.
    this.saveRetry(project.slug, card.id, null);
    const plan =
      cause === "out_of_scope"
        ? await this.planScopeRecovery(project, card, outside, why)
        : this.planRecovery(project, card, cause, why);
    await this.d.setCardStatus(project, card, "blocked");
    // The handoff lives on the issue, where the next run (or a person) will look.
    const comment = stopComment(cause, why, plan);
    await this.d.backend.comment(project, card, appendix ? `${comment}\n\n${appendix}` : comment);
    // Kept in the chat too, so the head's status file shows why the card stopped.
    this.d.tell(project.slug, sessionId, `${STOPPED}${why}`);
    this.d.sessions.end(sessionId);
    this.d.notify("card.blocked", `${card.id} blocked`, why.slice(0, 200), `/p/${project.slug}`);
    return "blocked";
  }
}

/** The ref a card's worktree is based on: the remote's default branch, fetched, or the local one without a remote. */
async function baseOf(worktree: string): Promise<string> {
  const git = new Git(worktree);
  const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
  if (hasRemote) await git.tryRun("fetch", "origin");
  const defaultBranch = await git.defaultBranch();
  return hasRemote ? `origin/${defaultBranch}` : defaultBranch;
}

/** A fang's own question with its options and recommendation, as the user (or a retry) reads it. */
function questionText(report: FangReport): string {
  return [
    report.question ?? report.summary,
    ...(report.options ?? []).map((o, i) => `${i + 1}. ${o}`),
    ...(report.recommendation ? [`Recommended: ${report.recommendation}`] : []),
  ].join("\n");
}

/** The irreversible final step of a one-way door: no judge and no research answers it. */
function onlyTheUser(report: FangReport | null): boolean {
  return (
    (report?.status === "needs_decision" || report?.status === "research_request") &&
    report.irreversible === true &&
    (report.scope ?? []).length === 0
  );
}

const CONTINUE = (branch: string) =>
  `Your worktree is on the card's existing branch \`${branch}\`, with the work of earlier runs. Review it and continue from it; do not start over. Every file the branch changes must be inside the write scope.`;

function retryBrief(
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
function resumeBrief(branch: string): string {
  return ["### Continuing earlier work", CONTINUE(branch)].join("\n");
}

/**
 * The report of a retry that implements nothing again: a conflict rebased without anything to resolve, or CI that
 * was cancelled. The work on the branch stands as it is.
 */
function unchangedReport(cause: BlockCause, defaultBranch: string): FangReport {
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
async function restartHead(worktree: string, branch: string | null, base: string): Promise<RestartHead> {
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

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Whether the branch's change of the lessons file is only the lines the heart's own lessons commits added. Judged by
 * content, not history: a fang that merges or rebases on the default branch brings other cards' lessons in, which
 * are not the branch's change.
 */
async function branchHasOnlyHeartLessons(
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
async function lessonDiffs(wt: Git, cardId: string, base: string): Promise<string[]> {
  const commits = await wt.commitsWithSubject(base, lessonsCommit(cardId));
  return Promise.all(commits.map((sha) => wt.commitDiff(sha, LESSONS_FILE)));
}

function prBody(
  project: Project,
  card: Card,
  report: FangReport,
  references: Array<{ github: string; sha: string }>,
  assumptions: Decision[],
): string {
  const lessons = report.lessons.filter((l) => l.scope === "project");
  return [
    closesIssue(project, card),
    "",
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
function withFacts(message: string, facts: string): string {
  return facts ? `${message}\n\n${facts}` : message;
}
