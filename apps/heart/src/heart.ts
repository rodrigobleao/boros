import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  Card,
  type CardDetails,
  type CardMigration,
  type CardStatus,
  type ChatMode,
  type Command,
  type ConnectivityState,
  cardIdOfFileName,
  cardMentions,
  commandLine,
  DEFAULT_CHAT_TITLE,
  type Digest,
  displayCardRef,
  type EditCardRequest,
  type EventName,
  type FeastState,
  fileSafeCardRef,
  type HealthReport,
  issueCardId,
  type Project,
  type QuestionGroup,
  RUNTIMES,
  type RunCommandAction,
  type RuntimeId,
  resolveCardRef,
  type SessionInfo,
  type Tier,
  type UndoEntry,
} from "@boros/shared";
import { z } from "zod";
import { Connectivity, clock } from "./connectivity/connectivity";
import type { CardsBackend } from "./core/backend";
import { heartKind } from "./core/card-kind";
import { Hub } from "./core/hub";
import { CardAliases } from "./db/card-aliases";
import type { Db } from "./db/database";
import { DecisionLedger } from "./decisions/ledger";
import { DecisionService } from "./decisions/service";
import { DigestService, type DigestSources } from "./digest/digest";
import { undoAction } from "./digest/undo";
import { UndoLog } from "./digest/undo-log";
import { Economy } from "./feast/economy";
import { type QuotaWindow, UsageTracker, windowText } from "./feast/usage";
import { Git } from "./git";
import { MigrationStore } from "./github/migration-store";
import { inspectorTools } from "./inspector/registry";
import type { InspectorTool } from "./inspector/types";
import { InterviewQueue, type PauseMatch, type QuotaPause } from "./interviews/queue";
import { footprintLine } from "./janitor/footprint";
import { Janitor } from "./janitor/janitor";
import { DenialTracker } from "./judge/denials";
import { Judge, type JudgeQuestion } from "./judge/judge";
import { Notifier } from "./notifications/notifier";
import { type BorosPaths, processPaths } from "./paths";
import { AdoptService } from "./pipeline/adopt";
import { sameProblem } from "./pipeline/duplicates";
import {
  blockedWhy,
  conflictProtocol,
  digestWhy,
  type LockfileExec,
  RecoveryStore,
} from "./pipeline/recovery";
import { RescueService } from "./pipeline/rescue";
import { CardRunner, type RetryFrom } from "./pipeline/runner";
import { scopeMatcher } from "./pipeline/write-request";
import { PreyService } from "./prey/service";
import { projectContext } from "./project/context";
import { LessonStore, LessonsService } from "./project/lessons";
import { References } from "./project/references";
import { PREY_SLUG, Projects } from "./projects";
import { Provisioner } from "./provisioning/provisioner";
import { CachedBackend, QueuedWrite } from "./reconcile/cached-backend";
import { Reconciler } from "./reconcile/reconciler";
import { RunLog } from "./runs/runs";
import { NO_TOKENS, type RunFacts, runSummaryLine } from "./runs/summary";
import type { QuotaReading, RuntimeAdapter } from "./runtimes/types";
import { concurrencyRules, exclusiveFilesIn, exclusiveGlobs } from "./scheduler/concurrency";
import { environmentCode, freeDiskGb } from "./scheduler/environment";
import { isCriticalFix, pickPreemptable } from "./scheduler/express";
import { ConflictFeedback } from "./scheduler/feedback";
import { memoryInUse } from "./scheduler/machine";
import { decideParallelism, diskLimit, type LoadSignals } from "./scheduler/parallel";
import {
  describePreflight,
  preflight,
  unknownContracts,
  unproducedContracts,
  unproducedReason,
} from "./scheduler/preflight";
import { RepoFiles } from "./scheduler/repo-files";
import { effectiveRisk } from "./scheduler/risk";
import { parseScope, type Scope } from "./scheduler/scope";
import {
  blockers,
  frozenContracts,
  holder,
  pickBatch,
  planBatch,
  type SchedulingInput,
  type Want,
} from "./scheduler/select";
import { ScopeWaits } from "./scheduler/waits";
import { type Build, healthReport, readBuild } from "./server/health";
import { cardChatTitle, titleFromMessage } from "./sessions/chats";
import { Instructions } from "./sessions/instructions";
import { SessionManager, tempIn } from "./sessions/manager";
import {
  type ActionCards,
  actionCards,
  type BacklogNewCard,
  type BugBlocks,
  type CardChanges,
  dependsOnFailed,
  type FollowUp,
  type HeadAction,
  namedCards,
  needsTap,
  parseActions,
  parseFangReport,
  parseQuestions,
  type ReadyNewCard,
  resolveActionRefs,
  resolveCardRefs,
  typedCommand,
} from "./sessions/protocol";
import type { SettingsStore } from "./settings/store";
import { StatusBoard, transcriptFile } from "./status/board";
import { maskSecrets } from "./transcripts/mask";
import { clearDeploy, deployRecord, HEALTHY_AFTER_MS, Updater, type UpdaterDeps } from "./update/updater";

/** An eat paused for quota reads the provider's quota again when the stored reading is older than this. */
const QUOTA_READ_MAX_AGE_MS = 5 * 60_000;

/** Where the heart reports what failed without anyone watching (the daemon's log). */
export interface HeartLog {
  warn(msg: string): void;
}

export interface HeartDeps {
  paths: BorosPaths;
  /** The daemon's log; absent, failures are only told to the user and the head. */
  log?: HeartLog;
  db: Db;
  settings: SettingsStore;
  backend: CardsBackend;
  adapters: Partial<Record<RuntimeId, RuntimeAdapter>>;
  /** GitHub access for provisioning new projects (hatch). Absent in tests. */
  github?: () => Promise<import("./github/github").GitHub>;
  /** Runtimes that passed `boros doctor`'s isolation test. */
  isolated?: (runtime: RuntimeId) => boolean;
  signals?: () => LoadSignals;
  now?: () => Date;
  /** Clone URL of a GitHub repository (tests point it to local folders). */
  referenceUrl?: (github: string) => string;
  /** Extra wait after a runtime's quota resets before a paused card continues (tests set 0). */
  quotaMarginMs?: number;
  /** How boros restarts, proves and installs a new version of itself (tests replace them). */
  update?: Partial<
    Pick<UpdaterDeps, "restart" | "smoke" | "install" | "build" | "checkEveryMs" | "settleEveryMs">
  >;
  /** How often to look at CI while waiting to merge (tests shorten it). */
  checksPollMs?: number;
  /** Tokens a research session may spend (ADR 0025); tests lower it. */
  researchTokenCap?: number;
  /** Runs the package manager that regenerates a conflicted lockfile (FIX-87); tests use a fake. */
  lockfileExec?: LockfileExec;
  /**
   * Folders where agent runtimes keep one temporary folder per working directory (`<root>/<cwd with every
   * non-alphanumeric character as "-">`): removed when a card ends, and watched for free space. Default: the Claude
   * runtime's `/tmp/claude-<uid>`.
   */
  agentTempDirs?: string[];
  /** How often the janitor sweeps boros's folders (principle 9); default every hour. */
  janitorEveryMs?: number;
  /**
   * How boros tells whether the internet answers (FIX-77), and how often it asks while offline. Absent, the network
   * always counts as up: a lost connection is reported as any machine problem.
   */
  connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number };
}

const JANITOR_EVERY_MS = 60 * 60 * 1000;

/** A machine.problem notification for one error code is sent at most once in this window. */
const MACHINE_PROBLEM_EVERY_MS = 60 * 60 * 1000;

/** Where the agent runtimes keep their per-working-directory temporary folders. */
function defaultAgentTempDirs(): string[] {
  let tmp = "/tmp";
  try {
    tmp = realpathSync("/tmp");
  } catch {
    // No /tmp to resolve (an unusual machine): the literal path is what the runtime would use too.
  }
  return [join(tmp, `claude-${process.getuid?.() ?? 0}`)];
}

/** A research session under way, and its wait while the runtime refuses it for quota. */
interface ResearchRun {
  project: string;
  /** Null for a head chat's interview question. */
  cardId: string | null;
  /** Its card was cancelled: it never waits for quota again. */
  cancelled: boolean;
  /** A refusal left unanswered because of that: nothing was researched, so nothing is decided. */
  abandoned: boolean;
  pause: { runtime: RuntimeId | null; window: QuotaWindow; wake: () => void } | null;
}

/**
 * The heart: composition root and control loop. Owns the heads, the scheduler tick, the Feast, Always Feasting,
 * commands and the privileged actions heads may request.
 */
export class Heart {
  readonly hub = new Hub();
  readonly projects: Projects;
  readonly sessions: SessionManager;
  readonly usage: UsageTracker;
  readonly notifier: Notifier;
  readonly runner: CardRunner;
  readonly instructions: Instructions;
  readonly references: References;
  readonly prey: PreyService;
  readonly economy: Economy;
  readonly provisioner: Provisioner;
  /** The decision ledger (ADR 0025). */
  readonly decisions: DecisionService;
  /** Answers fangs' questions and autonomous interviews instead of the user (brain/protocols/judge.md). */
  readonly judge: Judge;
  /** Card actions heads ran without waiting, with what each card was before (ADR 0026). */
  readonly undoLog: UndoLog;
  /** Each project's digest: what the user audits instead of approving (ADR 0026). */
  readonly digest: DigestService;
  /** `lick all`: backlog interviews, a few card chats at a time (ADR 0030). */
  readonly interviews: InterviewQueue;
  /** Blocked cards' causes and their automatic retries, which the tick starts when due (ADR 0040). */
  readonly recovery: RecoveryStore;
  /** How long Ready cards have waited for a write scope, and why (FIX-87). */
  readonly scopeWaits = new ScopeWaits();
  /** The conflict-share feedback on each project's shared-file limit (FIX-87). */
  readonly conflictFeedback: ConflictFeedback;
  /** Each checkout's tracked files, where the scheduler finds migrations inside folder scopes (FIX-87). */
  private readonly repoFiles: RepoFiles;
  /** Each eat and lick all, and the summary the user sees when it ends (UI-35). */
  readonly runs: RunLog;
  private running = new Map<string, Promise<unknown>>(); // key project/card
  /** The card in the express slot (project/card): one critical fix that runs beside the full agent slots. */
  private express: string | null = null;
  /**
   * Fixes for a bug that blocks every card (project/card -> the card that found it): they start at once, pausing a
   * running card if needed once the finder has parked and its own slot did not suffice.
   */
  private urgent = new Map<string, string>();
  /** Urgent fixes waiting for the running card asked to yield its slot to them (fix key -> paused card key). */
  private preempting = new Map<string, string>();
  /** Project slug ("" = global) -> the current Boros Head's session id. */
  private heads = new Map<string, string>();
  /** Work that must not overlap, by key (card creation per project). */
  private serial = new Map<string, Promise<void>>();
  /** Cards the user's edit is being saved to (project/card): they cannot start meanwhile. */
  private editing = new Set<string>();
  private mergeChain: Promise<unknown> = Promise.resolve();
  /** Merges holding or waiting for the merge lock: a restart never cuts one. */
  private merging = 0;
  private timer: NodeJS.Timeout | null = null;
  private janitorTimer: NodeJS.Timeout | null = null;
  /** Keeps boros's disk use bounded: leftovers every hour, the disk budget, the footprint (HEART-42). */
  readonly janitor: Janitor;
  private pendingActions = new Map<string, PendingHeadAction>();
  /** Outcomes of head actions, told to the chat that asked with its next message (session id; `none:<project>` while there is no head). */
  private headNotes = new Map<string, string[]>();
  readonly status: StatusBoard;
  readonly rescue: RescueService;
  readonly adopt: AdoptService;
  private readonly cardAliases: CardAliases;
  /** Adoptions running in the background (ADR 0016). */
  private adoptions = new Set<Promise<unknown>>();
  /** The periodic lessons pull requests (FIX-64). */
  private readonly lessons: LessonsService;
  /** Interviews told to continue after a restart, running in the background (ADR 0030). */
  private continuing = new Set<Promise<void>>();
  /** Chats whose quota-paused turn is being sent again. */
  private unpausing = new Set<string>();
  /** Research sessions under way, by session id. */
  private researches = new Map<string, ResearchRun>();
  readonly updater: Updater;
  /** Why no new card starts because the disk is low (as of the last tick); null when it has room. */
  private diskLow: string | null = null;
  private readonly agentTempDirs: string[];
  /** Keeps the card cache in step with GitHub; the tick only reads the cache (HEART-54). */
  private readonly reconciler: Reconciler;
  /** The backend everything in the heart writes through: each write is in the card cache at once. */
  private readonly backend: CachedBackend;
  /** Progress of card storage migrations, which the backend runs in the background (FIX-48). */
  private readonly migrationStore: MigrationStore;
  /** Whether boros reaches the internet; offline, cards are held and GitHub writes wait in order (FIX-77). */
  readonly connectivity: Connectivity<QueuedWrite>;
  /** The last tick was offline: the log says so once per outage. */
  private offlineTicked = false;
  /** A tick is under way, and an event asked for one more after it. */
  private ticking = false;
  private tickAgain = false;
  /** When a tick last completed its scheduling (GET /api/health). */
  private lastTickAt: Date | null = null;
  /** The version and commit this process booted on: read at once, as the checkout may move later. */
  private readonly build: Promise<Build>;
  /**
   * The recovery after a restart, while it runs: a tick waits for it, so it never takes the cards still cached as
   * running for finished work (which would end an eat that was on before the restart).
   */
  private recovering: Promise<unknown> | null = null;

  constructor(private readonly d: HeartDeps) {
    this.build = readBuild(d.paths.repo);
    this.agentTempDirs = d.agentTempDirs ?? defaultAgentTempDirs();
    this.migrationStore = new MigrationStore(d.db);
    d.backend.keepMigrations?.(this.migrationStore, () => this.now());
    this.connectivity = new Connectivity<QueuedWrite>({
      kv: { get: (k) => d.db.kvGet(k), set: (k, v) => d.db.kvSet(k, v) },
      now: this.now,
      probe: d.connectivity?.probe ?? (async () => true),
      probeEveryMs: d.connectivity?.probeEveryMs,
      notify: (title, body) => this.notify("machine.problem", title, body),
      write: QueuedWrite,
      apply: (w) => this.backend.apply(this.projects.get(w.project), w),
      log: (m) => d.log?.warn(m),
    });
    this.connectivity.onChange((online) => {
      this.hub.publish({ type: "connectivity.updated", connectivity: this.connectivityState() });
      for (const p of this.projects.list()) this.status.schedule(p);
      if (online) void this.resumeHeld().finally(() => this.wake());
    });
    this.reconciler = new Reconciler({
      backend: d.backend,
      intervalSeconds: () => d.settings.get().github.reconcileSeconds,
      replace: (project, cards) => this.replaceCards(project, cards),
      problem: (e, where) => this.problem(e, where),
      now: this.now,
      paused: () => this.connectivity.holdsWrites(),
    });
    this.backend = new CachedBackend(
      d.backend,
      {
        card: (project, card) => {
          // A rewrite carries no issue of its own: the cached one stays.
          const issue = card.issue ?? this.cachedCard(project.slug, card.id)?.issue;
          this.cacheCard(project.slug, issue ? { ...card, issue } : card);
        },
        status: (project, card, status) =>
          this.cacheCard(project.slug, { ...(this.cachedCard(project.slug, card.id) ?? card), status }),
        changed: (project) => {
          this.reconciler.touched(project.slug);
          this.wake();
        },
        checked: () => this.wake(),
      },
      this.connectivity,
    );
    this.projects = new Projects(d.paths.projectsFile);
    this.instructions = new Instructions(d.paths.brain);
    this.references = new References(d.paths.references, d.referenceUrl);
    this.prey = new PreyService({ dir: d.paths.prey, db: d.db, github: d.github, now: this.now });
    this.notifier = new Notifier(d.db, this.hub, d.settings, d.paths.vapid, this.now);
    this.usage = new UsageTracker(
      d.db,
      this.hub,
      (e, t, b) => this.notify(e, t, b),
      () => d.settings.get().alwaysFeasting.weeklyReserve,
      this.now,
      (runtime) => d.settings.get().runtimes[runtime]?.plan ?? "",
    );
    this.economy = new Economy({
      db: d.db,
      settings: d.settings,
      usage: this.usage,
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      finished: (project) => this.runEnded(project, "eat"),
      now: this.now,
    });
    this.provisioner = new Provisioner({
      projects: this.projects,
      settings: d.settings,
      backend: this.backend,
      references: this.references,
      prey: this.prey,
      github: d.github,
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      now: this.now,
    });
    this.sessions = new SessionManager({
      db: d.db,
      hub: this.hub,
      settings: d.settings,
      adapters: d.adapters,
      transcriptsDir: d.paths.transcripts,
      usage: this.usage,
      isolated: d.isolated ?? (() => true),
      brainVersion: this.instructions.version(),
      tempRoot: tempIn(d.paths.home),
      warn: (m) => this.d.log?.warn(m),
      problem: (e) => this.problem(e, "usage ledger"),
      inspector: (project) => this.inspectorTools(project),
      now: this.now,
    });
    this.janitor = new Janitor({
      dirs: {
        home: d.paths.home,
        worktrees: d.paths.worktrees,
        stores: d.paths.stores,
        sessionTemp: tempIn(d.paths.home),
        transcripts: d.paths.transcripts,
        logs: d.paths.logs,
        // launchd's heart.log and heart.err.log belong to the heart of this machine's data folder: a heart built on
        // another one (tests) leaves them alone.
        ...(resolve(d.paths.home) === resolve(processPaths().home) ? { heartLogs: d.paths.heartLogs } : {}),
        agentTemp: this.agentTempDirs,
      },
      liveSessions: () => this.sessions.liveIds(),
      // The janitor knows cards by their worktree folders (ADR 0035: a filesystem-safe form of the id).
      runningCards: () => this.runningFolders(),
      cardStatus: (project, folder) => this.cardOfFolder(project, folder)?.status ?? null,
      removeWorktree: (project, folder, path) => this.removeEndedWorktree(project, folder, path),
      pruneTranscripts: () => this.sessions.pruneTranscripts(),
      settings: () => d.settings.get().disk,
      notify: (title, body) => this.notify("disk.cleaned", title, body),
      warn: (m) => this.d.log?.warn(m),
      now: this.now,
    });
    this.decisions = new DecisionService({
      ledger: new DecisionLedger(d.db, this.now),
      sessions: this.researchSessions(),
      instructions: this.instructions,
      backend: this.backend,
      project: (slug) => this.projects.get(slug),
      publish: (project) => this.hub.publish({ type: "decisions.updated", project }, project),
      warn: (message) => this.d.log?.warn(message),
      defaultTokenBudget: () => d.settings.get().cards.defaultTokenBudget,
      tokenCap: d.researchTokenCap,
      now: this.now,
    });
    this.undoLog = new UndoLog(d.db, this.now);
    this.digest = new DigestService({
      db: d.db,
      settings: () => d.settings.get().notifications,
      projects: () => this.projects.list().map((p) => p.slug),
      sources: (project) => this.digestSources(project),
      singleRepo: (project) => this.singleRepo(project),
      send: (_project, title, body, url) => this.notify("digest.ready", title, body, url),
      now: this.now,
    });
    this.interviews = new InterviewQueue({
      db: d.db,
      settings: () => d.settings.get(),
      windowPct: () => this.usage.currentSessionPct(this.economy.runtime()),
      held: () => (this.updater.holding() ? "boros is updating itself" : null),
      cards: async (slug) => this.cards(this.projects.get(slug)),
      hasOpenChat: (slug, cardId) => this.sessions.chats.forCard(slug, cardId) !== undefined,
      open: async (slug, card, mode) => {
        const { session, created } = await this.openCardChat(
          slug,
          card.id,
          `lick ${card.id}: ${card.title}`,
          mode,
        );
        return { sessionId: session.id, created };
      },
      archive: (sessionId) => {
        this.archiveChat(sessionId);
      },
      setMode: (sessionId, mode) => {
        this.sessions.setChatMode(sessionId, mode);
      },
      publish: (project) => this.hub.publish({ type: "interviews.updated", project }, project),
      started: (project, cards) => {
        this.runs.start(project, "lick_all", cards);
      },
      failed: (project, card, why) => this.runs.fail(project, "lick_all", card, why),
      finished: (project) => this.runEnded(project, "lick_all"),
      warn: (message) => this.d.log?.warn(message),
      now: this.now,
    });
    this.runs = new RunLog({
      db: d.db,
      facts: (project, window) => this.runFacts(project, window),
      items: async (project) => (await this.digest.view(project)).items,
      now: this.now,
    });
    this.judge = new Judge({
      sessions: this.sessions,
      instructions: this.instructions,
      ledger: this.decisions.ledger,
      projectFacts: (project) => projectContext(project, this.prey, this.d.paths.references),
      warn: (message) => this.d.log?.warn(message),
    });
    this.recovery = new RecoveryStore(d.db, this.now);
    this.conflictFeedback = new ConflictFeedback(d.db, this.now);
    this.repoFiles = new RepoFiles(this.now, (m) => d.log?.warn(m));
    const lessons = new LessonStore(d.db, this.now);
    this.runner = new CardRunner({
      connectivity: this.connectivity,
      db: d.db,
      backend: this.backend,
      sessions: this.sessions,
      settings: d.settings,
      instructions: this.instructions,
      worktreesDir: d.paths.worktrees,
      references: this.references,
      preyDir: d.paths.prey,
      checksPollMs: d.checksPollMs,
      recordLessons: (p, c, texts) => lessons.add(p.slug, c.repo, c.id, texts),
      proposeToPrey: async (p, c, l) => {
        await this.provisioner.proposeToPrey(p, c, l);
      },
      recordMerge: (p, c, repoPath, firstPass) => {
        this.prey.recordMerge(p.slug, c.id, repoPath, firstPass);
        this.mergeOutcome(p.slug, c.id);
      },
      notify: (e, t, b, u) => this.notify(this.fangEvent(e, u), t, b, u),
      budgetExtended: (project, card, detail) => {
        this.digest.recordExtension(project.slug, card, detail);
        this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
      },
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      mergeLock: (fn) => this.mergeLock(fn),
      windowPct: () => this.economy.windowPct(),
      tell: (project, sessionId, text) => this.sessionMessage(project, sessionId, text),
      merged: (project) => this.updater.merged(project),
      quotaMarginMs: d.quotaMarginMs,
      quotaRestored: (runtime, window, since) => this.quotaRestored(runtime, window, since),
      widenScope: (project, card, paths, comment) => this.widenScope(project, card, paths, comment),
      followUps: (project, card, findings, sessionId, blocks) =>
        this.createFollowUps(project, card, findings, sessionId, blocks),
      slotFreed: () => this.tickSoon(),
      decisions: this.decisions,
      judge: this.judge,
      denials: new DenialTracker(d.db),
      agentTempDirs: this.agentTempDirs,
      recovery: this.recovery,
      conflictProtocol: () => conflictProtocol(d.paths.brain),
      // Read from the backend itself: nothing of it is cached.
      ...(d.backend.failedJobs ? { failedJobs: d.backend.failedJobs.bind(d.backend) } : {}),
      ...(d.lockfileExec ? { lockfileExec: d.lockfileExec } : {}),
    });
    this.cardAliases = new CardAliases(d.db);
    this.rescue = new RescueService({
      db: d.db,
      backend: this.backend,
      sessions: this.sessions,
      runner: this.runner,
      instructions: this.instructions,
      worktreesDir: d.paths.worktrees,
      logsDir: d.paths.logs,
      cards: (p) => this.cards(p),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      tell: (project, sessionId, text) => this.sessionMessage(project, sessionId, text),
      mergeLock: (fn) => this.mergeLock(fn),
      merged: (project) => this.updater.merged(project),
      now: this.now,
    });
    this.adopt = new AdoptService({
      db: d.db,
      backend: this.backend,
      runner: this.runner,
      worktreesDir: d.paths.worktrees,
      preyDir: d.paths.prey,
      cards: (p) => this.cards(p),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      mergeLock: (fn) => this.mergeLock(fn),
      recordMerge: (p, c, repoPath) => this.prey.recordMerge(p.slug, c.id, repoPath, true),
      merged: (project) => this.updater.merged(project),
      now: this.now,
    });
    this.lessons = new LessonsService({
      db: d.db,
      store: lessons,
      backend: this.backend,
      runner: this.runner,
      worktreesDir: d.paths.worktrees,
      projects: () => this.projects.list(),
      cards: (p) => this.cards(p),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      cardStatus: (project, card) => this.cachedCard(project, card)?.status ?? null,
      approvalRisks: () => d.settings.get().quality.approvalRisks,
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      mergeLock: (fn) => this.mergeLock(fn),
      merged: (project) => this.updater.merged(project),
      problem: (e, where) => this.problem(e, where),
      now: this.now,
    });
    this.updater = new Updater({
      repoDir: d.paths.repo,
      home: d.paths.home,
      // A card awaiting the user's approval runs nothing: a restart keeps it waiting (recover), so it never holds
      // an update back.
      busy: () =>
        this.busyCards().length > 0 ||
        this.rescue.isActive() ||
        this.adopt.isActive() ||
        this.lessons.isBusy(),
      unsafe: () => this.merging > 0 || this.rescue.isActive() || this.adopt.isActive(),
      checkpoint: () => this.checkpointRunning(),
      drainMs: () => d.settings.get().scheduler.updateDrainMinutes * 60_000,
      now: () => this.now().getTime(),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      kvGet: (k) => d.db.kvGet(k),
      kvSet: (k, v) => d.db.kvSet(k, v),
      restart: () => process.exit(0),
      ...d.update,
    });
    this.status = new StatusBoard({
      db: d.db,
      sessions: this.sessions,
      runner: this.runner,
      statusDir: d.paths.status,
      worktreesDir: d.paths.worktrees,
      singleRepo: (project) => this.singleRepo(project),
      chats: (project) =>
        this.sessions.chats.open(project).map((c) => ({
          id: c.sessionId,
          kind: c.info.kind,
          cardId: c.info.cardId,
          title: this.sessions.get(c.sessionId)?.title ?? "",
        })),
      machine: () => this.machineStatus(),
      now: this.now,
    });
    // A provider reading from a later window (an early reset): everything paused on it resumes (principle 5).
    this.usage.onReset((runtime, window) => this.quotaReset(runtime, window));
    // A plan or limits change cleared a runtime's readings: every project's digest says so.
    this.usage.onLimitsChanged((runtime, why) => this.limitsChanged(runtime, why));
    // Every card or session event refreshes the project's status files (heads' chats do not).
    this.hub.subscribe("*", (msg) => {
      const slug =
        msg.type === "card.updated"
          ? msg.project
          : msg.type === "session.updated"
            ? msg.session.kind === "fang" || msg.session.kind === "chew"
              ? msg.session.project
              : null
            : msg.type === "chat.message"
              ? this.cardSessionProject(msg.message.sessionId)
              : null;
      const project = slug ? this.projects.list().find((p) => p.slug === slug) : undefined;
      if (project) this.status.schedule(project);
    });
  }

  private cardSessionProject(sessionId: string): string | null {
    const info = this.sessions.get(sessionId);
    return info && (info.kind === "fang" || info.kind === "chew") ? info.project : null;
  }

  /**
   * A fang that waits for the user on the irreversible final step of a one-way door is time sensitive (ADR 0026):
   * the runner's escalation of such a question is sent as card.one_way_door instead of card.needs_decision.
   */
  private fangEvent(event: EventName, url?: string): EventName {
    if (event !== "card.needs_decision" || !url) return event;
    const match = /^\/p\/([^/]+)\/fang\/([^/]+)$/.exec(url);
    const fang = match ? this.runner.fangOf(match[1] ?? "", match[2] ?? "") : null;
    if (!fang) return event;
    const last = this.sessions
      .messages(fang)
      .filter((m) => m.role === "assistant")
      .at(-1);
    const report = last ? parseFangReport(last.text) : null;
    return report?.status === "needs_decision" && report.irreversible ? "card.one_way_door" : event;
  }

  private now = (): Date => (this.d.now ?? (() => new Date()))();

  // ---------- lifecycle ----------

  start(tickMs = 5_000): void {
    // A heart that boots during an outage keeps probing until the connection returns.
    this.connectivity.start();
    void this.recover()
      .then(() => this.readQuotas(true))
      .then(() => Promise.all(this.projects.list().map((p) => this.refreshStatus(p.slug))))
      // After a restart no session of the previous process runs: the first sweep removes their temp folders.
      .then(() => this.sweepDisk())
      // Agent turns never hold up recovery: lick all resumes last, its interviews in the background.
      .then(() => this.resumeInterviews())
      .catch((e) => this.problem(e));
    this.timer = setInterval(() => this.wake(), tickMs);
    this.janitorTimer = setInterval(() => void this.sweepDisk(), this.d.janitorEveryMs ?? JANITOR_EVERY_MS);
  }

  /**
   * Read the quota of every runtime that has a read-only reader (ADR 0049). At boot all of them; later, only when an
   * eat is paused for quota and the stored reading is older than five minutes. Never starts a model turn; failures
   * are logged and the tick goes on.
   */
  private async readQuotas(boot: boolean): Promise<void> {
    if (!boot) {
      const paused = this.projects.list().some((p) => {
        const e = this.economy.eatState(p.slug);
        return e.state === "paused" && e.reason === "usage";
      });
      if (!paused) return;
    }
    for (const [runtime, adapter] of Object.entries(this.d.adapters) as Array<[RuntimeId, RuntimeAdapter]>) {
      if (!adapter.readQuota) continue;
      await this.usage
        .refresh(
          runtime,
          () => adapter.readQuota?.() as Promise<QuotaReading>,
          (m) => this.d.log?.warn(m),
          boot ? undefined : QUOTA_READ_MAX_AGE_MS,
        )
        .catch((e: unknown) => this.problem(e, "quota reader"));
    }
  }

  /** One janitor sweep (principle 9); its failures are reported, never thrown. */
  async sweepDisk(): Promise<void> {
    await this.janitor.sweep().catch((e: unknown) => this.problem(e, "janitor"));
  }

  /**
   * The read-only inspector tools a session of this project gets (ADR 0049): a project's session reads its own
   * project, a global one (null) every project. Every read goes through the database's reads or a service's.
   */
  inspectorTools(project: string | null): InspectorTool[] {
    const db = this.d.db;
    return inspectorTools({
      project,
      db: {
        get: (sql, ...params) => db.get(sql, ...params),
        all: (sql, ...params) => db.all(sql, ...params),
        kvGet: (key) => db.kvGet(key),
      },
      cards: {
        list: (slug) =>
          db
            .all<{ json: string; updated_at: string }>(
              slug === null
                ? "SELECT json, updated_at FROM cards ORDER BY project, rowid"
                : "SELECT json, updated_at FROM cards WHERE project = ? ORDER BY rowid",
              ...(slug === null ? [] : [slug]),
            )
            .map((r) => ({ card: JSON.parse(r.json) as Card, updatedAt: r.updated_at })),
      },
      sessions: this.sessions,
      notifier: this.notifier,
      digest: this.digest,
      interviews: this.interviews,
      usage: this.usage,
      updater: this.updater,
      settings: () => this.d.settings.get(),
      paths: this.d.paths,
      now: this.now,
    });
  }

  /** The last status boros cached for a card, or null when it does not know it. */
  /** Whether a project has one repository: its cards are shown `#12` there, `repo#12` otherwise (ADR 0035). */
  private singleRepo(project: string): boolean {
    return this.projects.list().find((p) => p.slug === project)?.repos.length === 1;
  }

  /** The card a worktree folder is named after: its id in a filesystem-safe form, or the old id it ran under. */
  private cardOfFolder(project: string, folder: string): Card | null {
    return (
      this.cachedCard(project, cardIdOfFileName(folder)) ??
      this.cachedCards(project).find((c) => c.alias === folder) ??
      null
    );
  }

  /** `<project>/<folder>` of every running card's worktree, under either name it may have. */
  private runningFolders(): Set<string> {
    const out = new Set<string>();
    for (const key of this.running.keys()) {
      const at = key.indexOf("/");
      const project = key.slice(0, at);
      const id = key.slice(at + 1);
      out.add(`${project}/${fileSafeCardRef(id)}`);
      const alias = this.cachedCard(project, id)?.alias;
      if (alias) out.add(`${project}/${alias}`);
    }
    return out;
  }

  private cachedCard(project: string, id: string): Card | null {
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project,
      id,
    );
    return row ? (JSON.parse(row.json) as Card) : null;
  }

  /**
   * The janitor's removal of a done or cancelled card's worktree: a cancelled card's work is kept on its branch
   * first (and its worktree stays if that fails); a done card's work is merged, so its folder goes in any case.
   */
  private async removeEndedWorktree(slug: string, folder: string, path: string): Promise<void> {
    const project = this.projects.list().find((p) => p.slug === slug);
    const card = this.cardOfFolder(slug, folder);
    if (!project || !card) return;
    if (card.status === "cancelled") {
      await this.dropWorktree(project, card);
      return;
    }
    const repo = project.repos.find((r) => r.name === card.repo);
    if (repo) await new Git(repo.path).removeWorktree(path);
    if (existsSync(path)) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }

  /**
   * After a restart (upgrade, crash, reboot) nothing from the previous process is running: end its sessions,
   * release its leases and put its cards back in Ready so they run again: on their branch when it is on the remote
   * (its pull request is never overwritten) or they were retried, otherwise from the default branch. A card awaiting
   * approval was not running: it waits for the approval again. A blocked card's run had ended, even if its lease was
   * not released yet: it stays blocked, for its automatic retry or the user. The next tick starts the Ready ones again
   * by itself, ahead of new cards and whether or not their project eats (see resumeRecovered).
   */
  async recover(): Promise<string[]> {
    const run = this.recoverCards();
    this.recovering = run.catch(() => {});
    return run;
  }

  private async recoverCards(): Promise<string[]> {
    const ended = this.now().toISOString();
    this.d.db.run("UPDATE sessions SET state = 'ended', ended_at = ? WHERE state != 'ended'", ended);
    // Listed first: a card made before ADR 0035 moves its stored state, its lease too, to its issue reference.
    const listed = new Map<string, Card[]>();
    for (const project of this.projects.list())
      listed.set(
        project.slug,
        await this.cards(project).catch((e) => {
          this.problem(e, `card list of ${project.slug}`);
          return [] as Card[];
        }),
      );
    const leases = this.d.db.all<{ project: string; card_id: string }>("SELECT project, card_id FROM leases");
    this.d.db.run("DELETE FROM leases");
    const restarted: string[] = [];
    // A card whose run ended without releasing its status holds no lease either: nothing runs it after a restart.
    const orphans: Array<{ project: string; card_id: string }> = [];
    for (const project of this.projects.list()) {
      const cards = listed.get(project.slug) ?? [];
      for (const c of cards)
        if (
          (c.status === "in_progress" ||
            c.status === "review" ||
            c.status === "awaiting_approval" ||
            c.status === "merging") &&
          !leases.some((l) => l.project === project.slug && l.card_id === c.id)
        )
          orphans.push({ project: project.slug, card_id: c.id });
    }
    for (const l of [...leases, ...orphans]) {
      const project = this.projects.list().find((p) => p.slug === l.project);
      if (!project) continue;
      const card = (await this.cards(project)).find((c) => c.id === l.card_id);
      if (!card || card.status === "done" || card.status === "cancelled" || card.status === "blocked")
        continue;
      // Held while offline (FIX-77): it stays in progress and resumes with its session once online.
      if (this.connectivity.isHeld(project.slug, card.id)) continue;
      if (
        // Approved and merging when it stopped: the approval was recorded, so it merges without asking again.
        (card.status === "awaiting_approval" || card.status === "merging") &&
        heartKind(card) === null &&
        this.runner.canResumeApproval(project.slug, card.id)
      ) {
        // Nothing of it was running: its work is pushed and its pull request waits for the user's approval.
        this.resumeApproval(project, card);
        continue;
      }
      if (heartKind(card) === "adopt" || heartKind(card) === "lessons") {
        // Cheap to do again: the head can ask for the same adoption, and the lessons are still waiting.
        await this.setCardStatus(project, card, "cancelled");
        continue;
      }
      if (heartKind(card) === "rescue") {
        // A rescue is a conversation: it cannot resume by itself. Its work is kept on its branch.
        await new Git(this.runner.worktreeOf(project.slug, card))
          .commitAll(`wip(${card.id}): kept at restart`)
          .catch(() => false);
        await this.setCardStatus(project, card, "cancelled");
        await this.backend
          .comment(
            project,
            card,
            "### boros restarted during this rescue\n\nIts work was kept on its branch. Start a new rescue to continue.",
          )
          .catch(() => {});
        continue;
      }
      // Its next run continues on its branch whenever that branch is on the remote (FIX-63).
      const from = this.runner.isRetry(project.slug, card.id)
        ? "continues on its branch"
        : "continues on its branch if it pushed one, otherwise starts from the default branch";
      await this.setCardStatus(project, card, "ready");
      restarted.push(`${project.slug}/${card.id}`);
      this.rememberResume(`${project.slug}/${card.id}`);
      this.notify(
        "card.handoff",
        `${card.id} will start again`,
        `boros restarted while this card was running. It starts again by itself and ${from}.`,
        `/p/${project.slug}/board`,
      );
    }
    return restarted;
  }

  /** Cards a restart interrupted (project/card): the tick starts them again first. Kept across restarts. */
  private resumeList(): string[] {
    const raw = this.d.db.kvGet(RESUME_KEY);
    if (!raw) return [];
    try {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
    } catch (e) {
      this.problem(new Error(`unreadable ${RESUME_KEY}: ${e instanceof Error ? e.message : String(e)}`));
      return [];
    }
  }

  private saveResumeList(keys: string[]): void {
    this.d.db.kvSet(RESUME_KEY, keys.length > 0 ? JSON.stringify(keys) : "");
  }

  private rememberResume(key: string): void {
    const keys = this.resumeList();
    if (!keys.includes(key)) this.saveResumeList([...keys, key]);
  }

  /**
   * Start again the cards a restart interrupted, in the free slots, before any new card and whatever the project's
   * eat state. Like any card they wait while the disk is low or no slot is free (principle 7). A card that is no
   * longer Ready (the user cancelled or moved it) or whose project was removed is forgotten; one being edited, whose
   * write scope overlaps a running card's lease, or whose project's cards cannot be read, waits for a later tick.
   * Returns the slots left.
   */
  private async resumeRecovered(
    projects: Project[],
    cardsBy: Map<string, Card[]>,
    slots: number,
  ): Promise<number> {
    const keys = this.resumeList();
    if (keys.length === 0) return slots;
    let free = slots;
    const left: string[] = [];
    for (const key of keys) {
      const slash = key.indexOf("/");
      const slug = key.slice(0, slash);
      const id = key.slice(slash + 1);
      const project = projects.find((p) => p.slug === slug);
      if (!project || this.running.has(key)) continue;
      if (this.diskLow || free <= 0) {
        left.push(key);
        continue;
      }
      const cards =
        cardsBy.get(slug) ??
        (await this.cards(project).catch((e: unknown) => {
          this.problem(e, `card list of ${slug} to resume ${id} after a restart`);
          return null;
        }));
      if (!cards) {
        left.push(key);
        continue;
      }
      const card = cards.find((c) => c.id === id);
      if (card?.status !== "ready") continue;
      // Like any start, it waits while it is being edited, its write scope overlaps a running card's lease or a
      // contract it consumes is not ready (recover() released every lease, so nothing else guards the scope).
      // It competes with the cards its project may start, so it respects their reservations (FIX-99).
      const eligible = this.economy.eligible(slug);
      const picked = this.pick(
        cards,
        (c) => c.id === id || eligible(c),
        (c) => c.id === id,
      );
      if (!picked) {
        left.push(key);
        continue;
      }
      this.launch(project, picked);
      if (cardsBy.has(slug)) this.markStarted(cardsBy, slug, id);
      free--;
    }
    this.saveResumeList(left);
    return free;
  }

  stop(): void {
    this.connectivity.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.janitorTimer) clearInterval(this.janitorTimer);
    this.status.stop();
  }

  brainVersion(): string {
    return this.instructions.version();
  }

  /** The health contract the out-of-band watchdog polls (ADR 0041). */
  async health(): Promise<HealthReport> {
    const build = await this.build;
    return healthReport({
      db: this.d.db,
      build,
      lastTickAt: this.lastTickAt,
      updating: this.updater.holding(),
      drainDeadline: this.updater.drain()?.deadline ?? null,
      runningCards: this.busyCards().length,
    });
  }

  // ---------- projects ----------

  /**
   * A project's cards from the local cache, reconciled with GitHub first when its interval has passed or boros
   * changed one of them (HEART-54). A failed reconcile keeps the last cache and is reported.
   */
  async cards(project: Project): Promise<Card[]> {
    await this.reconciler.refresh(project);
    return this.cachedCards(project.slug);
  }

  /**
   * The board's cards (FIX-59): the cache as it is, at once, with any due reconcile running behind the answer; what
   * it changes reaches the open board as `card.updated`. Only a project never listed yet waits for GitHub, and
   * fails when that listing did, so an unknown board is never answered as an empty one.
   */
  async boardCards(project: Project): Promise<Card[]> {
    const listed = () => this.d.db.kvGet(listedKey(project.slug)) !== null;
    const known = listed() || this.cachedCards(project.slug).length > 0;
    const refresh = this.reconciler.refresh(project);
    if (known) {
      void refresh.catch((e) => this.problem(e, `card reconcile of ${project.slug}`));
      return this.cachedCards(project.slug);
    }
    await refresh;
    const cards = this.cachedCards(project.slug);
    if (cards.length === 0 && !listed())
      throw new Error(`${project.slug}'s cards could not be listed on GitHub yet; boros will try again`);
    return cards;
  }

  private cachedCards(project: string): Card[] {
    return this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ? ORDER BY rowid", project)
      .map((r) => JSON.parse(r.json) as Card);
  }

  /** GitHub is the source of truth: the cache becomes its list, in its order, and a card gone from it leaves. */
  private replaceCards(project: Project, cards: Card[]): void {
    const gone = new Map(this.cachedCards(project.slug).map((c) => [c.id, c]));
    const changed = cards.filter((c) => {
      const before = gone.get(c.id);
      gone.delete(c.id);
      // Compared as stored: JSON drops the fields a listing leaves undefined.
      return !isDeepStrictEqual(before, JSON.parse(JSON.stringify(c)));
    });
    this.d.db.tx(() => {
      // Cards made before ADR 0035 now read under their issue reference: what was stored under their old id follows.
      const moved = this.cardAliases.adopt(project.slug, cards);
      if (moved.length > 0)
        this.d.log?.warn(
          `${project.slug}: ${moved.length} card(s) now known by their issue (${moved.join(", ")})`,
        );
      this.d.db.run("DELETE FROM cards WHERE project = ?", project.slug);
      for (const c of cards) this.cacheCard(project.slug, c);
      this.d.db.kvSet(listedKey(project.slug), this.now().toISOString());
    });
    // Open boards hear what changed on GitHub; a card gone from it reads as cancelled.
    const removed = [...gone.values()].map((c) => ({ ...c, status: "cancelled" as const }));
    for (const c of [...changed, ...removed])
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId: c.id, status: c.status },
        project.slug,
      );
  }

  /**
   * An event the loop acts on at once (a card moved or merged, an answer, a CI result): a tick now, while the loop
   * runs (start). Before that, only the heart's own commands tick.
   */
  private wake(): void {
    if (this.timer) this.tickSoon();
  }

  /**
   * One tick now, or one more right after the running one: the loop's timer and every event tick through here, so
   * they never overlap one another. A command (eat, resume) still awaits its own tick at once.
   */
  private tickSoon(): void {
    if (this.ticking) {
      this.tickAgain = true;
      return;
    }
    this.ticking = true;
    void this.tick()
      .catch((e) => this.problem(e))
      .finally(() => {
        this.ticking = false;
        if (!this.tickAgain) return;
        this.tickAgain = false;
        this.tickSoon();
      });
  }

  /** Card storage migrations not finished: `boros status` and the UI show them. */
  cardMigrations(): CardMigration[] {
    const known = new Set(this.projects.list().map((p) => p.slug));
    return this.migrationStore.unfinished().filter((m) => known.has(m.project));
  }

  /** Unfinished migrations that are due run again, without the tick waiting for them. */
  private resumeMigrations(projects: Project[]): void {
    const now = this.now().getTime();
    for (const m of this.cardMigrations()) {
      const project = projects.find((p) => p.slug === m.project);
      if (!project || (m.retryAt && Date.parse(m.retryAt) > now)) continue;
      void this.d.backend
        .resumeMigration?.(project)
        .catch((e) => this.problem(e, `card migration of ${project.slug}`));
    }
  }

  private migrationLines(project: string): string[] {
    const migration = this.cardMigrations().find((m) => m.project === project);
    if (!migration) return [];
    const { done, total, failures, retryAt } = migration;
    const minutes = retryAt ? Math.ceil((Date.parse(retryAt) - this.now().getTime()) / 60_000) : 0;
    return [
      `- moving cards to GitHub fields: ${done}/${total} moved, ${failures.length} failed${minutes > 0 ? `, retrying in ${minutes} min` : ""}`,
      ...failures.slice(0, 5).map((f) => `  - ${f.card}: ${f.error}`),
      ...(failures.length > 5 ? [`  - and ${failures.length - 5} more`] : []),
    ];
  }

  /** The statuses of a project's cards as last cached: for views polled too often to ask GitHub. */
  cardStatuses(project: string): CardStatus[] {
    return this.d.db
      .all<{ status: CardStatus }>("SELECT status FROM cards WHERE project = ?", project)
      .map((r) => r.status);
  }

  /** A card and its live state, or null when there is no such project or card. */
  async cardDetails(projectSlug: string, cardId: string): Promise<CardDetails | null> {
    const project = this.projects.list().find((p) => p.slug === projectSlug);
    if (!project) return null;
    // Live updates ask often: only a card the cache does not know yet is looked up on GitHub.
    const cached = await this.status.details(project.slug, cardId);
    if (cached) return cached;
    await this.cards(project);
    return this.status.details(project.slug, cardId);
  }

  /** The local copy of a card (status files and the head's facts read it without calling GitHub). */
  private cacheCard(project: string, c: Card): void {
    this.d.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project, id) DO UPDATE SET status = excluded.status, risk = excluded.risk, json = excluded.json, updated_at = excluded.updated_at",
      project,
      c.id,
      c.status,
      c.risk,
      JSON.stringify(c),
      this.now().toISOString(),
    );
    // An interview of lick all ends when its card leaves the backlog (promoted or cancelled).
    this.interviews.cardChanged(project, c);
    // A card chat leaves the sidebar with its card; it stays readable in History.
    if (c.status === "done" || c.status === "cancelled") {
      // A done or cancelled card is never retried automatically (ADR 0040).
      this.recovery.drop(project, c.id);
      const chat = this.sessions.chats.forCard(project, c.id);
      if (chat) this.archiveChat(chat.sessionId);
    }
  }

  /** `merged: false`: the card is done without a merge of its own, so the digest does not list it as merged. */
  private async setCardStatus(
    project: Project,
    card: Card,
    status: CardStatus,
    { merged = true }: { merged?: boolean } = {},
  ): Promise<void> {
    await this.backend.setStatus(project, card, status);
    // A cancelled card leaves no pull request open, whoever cancelled it; its branch keeps the work.
    if (status === "cancelled") {
      // A lessons card waiting for approval is no running card: release its wait, so it sees it was cancelled.
      if (heartKind(card) === "lessons") this.runner.approve(project.slug, card.id);
      // A running card's own run keeps its work and removes its worktree when it stops.
      if (!this.running.has(`${project.slug}/${card.id}`)) await this.dropWorktree(project, card);
      const closed = await this.backend
        .closePullRequests(project, card, `Closed: card ${card.id} was cancelled. Its branch is kept.`)
        .catch((e) => {
          this.problem(e, `closing ${card.id}'s pull request`);
          return [] as number[];
        });
      if (closed.length > 0)
        await this.backend
          .comment(project, card, `Closed its pull request(s): ${closed.map((n) => `#${n}`).join(", ")}.`)
          .catch(() => {});
    }
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project.slug,
      card.id,
    );
    this.cacheCard(project.slug, { ...(row ? (JSON.parse(row.json) as Card) : card), status });
    if (status === "done" && merged) this.digest.recordMerged(project.slug, card);
    this.hub.publish({ type: "card.updated", project: project.slug, cardId: card.id, status }, project.slug);
  }

  /**
   * A cancelled card nobody runs no longer needs its worktree: its unfinished work is committed to its branch, which
   * is kept, and the worktree goes.
   */
  private async dropWorktree(project: Project, card: Card): Promise<void> {
    const worktree = this.runner.worktreeOf(project.slug, card);
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo || !existsSync(worktree)) return;
    try {
      await new Git(worktree).commitAll(`wip(${card.id}): kept when cancelled`);
      await new Git(repo.path).removeWorktree(worktree);
    } catch (e) {
      // Never remove a worktree whose work could not be kept.
      this.problem(e, `keeping ${card.id}'s work before removing its worktree`);
    }
  }

  // ---------- heads ----------

  /**
   * The current Boros Head of a project, or the global head when project is null. Created on first use. Project-wide
   * events go to it (ADR 0027).
   */
  head(
    projectSlug: string | null,
    override?: { runtime: RuntimeId; tier: Tier },
    seed?: string,
  ): SessionInfo {
    const key = projectSlug ?? "";
    const existing = this.heads.get(key);
    if (existing && !override) {
      const info = this.sessions.get(existing);
      if (info && info.state !== "ended") return info;
    }
    if (projectSlug !== null) {
      const current = this.sessions.chats.currentBoros(projectSlug);
      if (current) return this.reviveChat(current.sessionId, override, seed);
      const id = randomUUID();
      this.sessions.chats.register(id, projectSlug, "boros", null);
      const info = this.spawnProjectHead(projectSlug, { id, title: BOROS_HEAD_TITLE, override });
      this.heads.set(key, info.id);
      return info;
    }
    // After a restart the interview continues where it stopped: seed the new head with the previous one.
    if (!seed && !existing) seed = this.previousGlobalConversation();
    const info = this.sessions.start({
      project: null,
      kind: "global",
      role: "head",
      risk: null,
      title: BOROS_HEAD_TITLE,
      cardId: null,
      cwd: this.d.paths.settingsRepo,
      level: "planner",
      instructions:
        this.instructions.global(this.projects.list()) +
        (seed ? `\n\n---\n\n## Conversation so far\n${seed}` : ""),
      readDirs: [
        ...this.projects.list().flatMap((p) => p.repos.map((r) => r.path)),
        this.d.paths.prey,
        this.d.paths.references,
        this.d.paths.status,
      ],
      skillDirs: [join(this.d.paths.brain, "skills")],
      allowWebSearch: true,
      override,
    });
    if (existing && override) this.sessions.end(existing);
    this.heads.set(key, info.id);
    return this.sessions.get(info.id) ?? info;
  }

  /** Start a project's head session: the chat's agent, in the project's main repository (read-only). */
  private spawnProjectHead(
    projectSlug: string,
    opts: { id: string; title: string; seed?: string; override?: { runtime: RuntimeId; tier: Tier } },
  ): SessionInfo {
    const project = this.projects.get(projectSlug);
    const [main, ...others] = project.repos;
    if (!main) throw new Error(`project ${projectSlug} has no repository`);
    const info = this.sessions.start({
      id: opts.id,
      project: projectSlug,
      kind: "head",
      role: "head",
      risk: null,
      title: opts.title,
      cardId: null,
      // The head runs in the project's main repository (read-only), so the runtime loads its own rules.
      cwd: main.path,
      level: "planner",
      instructions:
        this.instructions.head(
          project,
          this.d.settings.get(),
          `${projectContext(project, this.prey, this.d.paths.references)}\n\n${this.statusFacts(projectSlug)}`,
        ) + (opts.seed ? `\n\n---\n\n## Conversation so far\n${opts.seed}` : ""),
      readDirs: [
        ...others.map((r) => r.path),
        this.d.paths.prey,
        this.d.paths.references,
        this.status.dir(projectSlug),
      ],
      skillDirs: [join(this.d.paths.brain, "skills")],
      allowWebSearch: true,
      override: opts.override,
    });
    this.status.schedule(project);
    return this.sessions.get(info.id) ?? info;
  }

  /**
   * Run an open chat's head again, reseeded from the chat's own messages: after a restart, or with another model.
   * The chat keeps its id, history and mode.
   */
  private reviveChat(
    sessionId: string,
    override?: { runtime: RuntimeId; tier: Tier },
    seed?: string,
  ): SessionInfo {
    const info = this.sessions.get(sessionId);
    const chat = this.sessions.chats.get(sessionId);
    if (!info || !chat) throw new Error("unknown chat");
    if (info.chat?.archivedAt) throw new Error("this chat is archived; it is in History");
    if (this.sessions.isLive(sessionId) && !override) return info;
    const history = seed ?? this.conversationOf(sessionId);
    if (this.sessions.isLive(sessionId)) this.sessions.end(sessionId);
    const started = this.spawnProjectHead(chat.project, {
      id: sessionId,
      title: info.title,
      seed: history,
      override,
    });
    if (chat.info.kind === "boros") this.heads.set(chat.project, sessionId);
    return started;
  }

  /** A chat's own last messages, to seed its head. */
  private conversationOf(sessionId: string): string | undefined {
    const text = this.sessions
      .messages(sessionId)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-30)
      .map((m) => `${m.role}: ${m.text}`)
      .join("\n");
    return text || undefined;
  }

  /** The global head's previous conversation (project heads are revived from their own chat). */
  private previousGlobalConversation(): string | undefined {
    const last = this.d.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE kind = ? AND project IS NULL ORDER BY started_at DESC LIMIT 1",
      "global",
    );
    return last ? this.conversationOf(last.id) : undefined;
  }

  /**
   * After a restart lick all continues (ADR 0030): interviews whose chat is gone end, autonomous ones are told to go
   * on where they stopped (nobody else would write to them), and free slots open the next cards. The continue turns
   * run in the background: this resolves without waiting for any agent.
   */
  async resumeInterviews(): Promise<void> {
    const open = (sessionId: string) => {
      const chat = this.sessions.chats.get(sessionId);
      return chat !== undefined && !chat.info.archivedAt;
    };
    for (const { sessionId } of this.interviews.recover(open)) {
      if (this.sessions.chatMode(sessionId) !== "autonomous" || this.unpausing.has(sessionId)) continue;
      this.inBackground(this.continueInterview(sessionId), `resuming the interview in chat ${sessionId}`);
    }
    await this.interviews.pumpAll();
  }

  /** Tell an interview's head that boros restarted, and handle its answer like any head turn. */
  private async continueInterview(sessionId: string): Promise<void> {
    const info = this.reviveChat(sessionId);
    await this.headTurn(
      info,
      "boros restarted during this interview: continue it where it stopped.",
      "heart",
    );
  }

  /** A head turn nobody awaits; `idle()` does. */
  private inBackground(work: Promise<void>, where: string): void {
    const run: Promise<void> = work
      .catch((e: unknown) => this.problem(e, where))
      .finally(() => this.continuing.delete(run));
    this.continuing.add(run);
  }

  /**
   * Send a head its message and act on what it answers. A lick all interview refused for quota is paused instead:
   * the refusal answers nothing, and the heart sends the message again by itself (principle 5). `resuming` is the
   * pause whose message this turn sends again.
   */
  private async headTurn(
    info: SessionInfo,
    text: string,
    from: "user" | "heart",
    opts: { round?: number; resuming?: QuotaPause; reporting?: boolean } = {},
  ): Promise<void> {
    const paused = this.interviews.unpause(info.id) ?? opts.resuming;
    const message = opts.resuming?.message ?? text;
    const turn = await this.sessions.send(info.id, text, from, this.headFacts(info));
    if (turn.quota) {
      const refusal = { runtime: info.runtime, ...turn.quota };
      if (this.pauseInterview(info.project, info.id, refusal, message, paused)) return;
    }
    if (paused) {
      // A try that failed for another reason answered nothing either: it stays paused until the next one.
      if (turn.isError) {
        const refusal = { runtime: info.runtime, window: paused.window, resetsAt: null };
        if (this.pauseInterview(info.project, info.id, refusal, message, paused)) return;
      } else this.quotaRestored(info.runtime, paused.window, new Date(paused.since));
    }
    await this.handleHeadOutput(info.project, turn.text, info.id, opts.round, opts.reporting);
  }

  /**
   * Pause an interview until its window resets, or until the next try (`feast.quotaRetryMinutes`) in case the
   * provider reset it early, whichever comes first. Only the first pause of a refusal is told in the chat. False when
   * the chat is not an interview of lick all.
   */
  private pauseInterview(
    project: string | null,
    sessionId: string,
    refusal: { runtime: string; window: QuotaWindow; resetsAt: string | null },
    message: string,
    previous?: QuotaPause | null,
  ): boolean {
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = refusal.resetsAt ? Date.parse(refusal.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    const retryAt = new Date(now + Math.min(untilReset, minutes * 60_000)).toISOString();
    const paused = this.interviews.pause(sessionId, {
      runtime: refusal.runtime,
      window: refusal.window,
      retryAt,
      since: previous?.since ?? new Date(now).toISOString(),
      message,
    });
    if (paused && !previous) {
      const at = new Date(now + untilReset).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      this.sessionMessage(
        project,
        sessionId,
        `Paused: the runtime's ${refusal.window} quota is used up. The interview continues by itself at ${at}; boros tries again every ${minutes} minutes in case it resets early.`,
      );
    }
    return paused;
  }

  /** Send every interview whose quota pause is due its message again, in the background. */
  private continuePausedInterviews(): void {
    const now = this.now().getTime();
    for (const { project: _project, card, sessionId, ...pause } of this.interviews.pausedByQuota()) {
      if (Date.parse(pause.retryAt) > now || this.unpausing.has(sessionId)) continue;
      this.unpausing.add(sessionId);
      const send = async () => {
        try {
          await this.headTurn(
            this.reviveChat(sessionId),
            `The runtime's quota stopped your last turn: continue it where it stopped. The message you were answering:\n\n${pause.message}`,
            "heart",
            { resuming: pause },
          );
        } catch (e) {
          // Tried again later, not on every tick.
          const retry = this.d.settings.get().feast.quotaRetryMinutes * 60_000;
          this.interviews.pause(sessionId, { ...pause, retryAt: new Date(now + retry).toISOString() });
          throw e;
        } finally {
          this.unpausing.delete(sessionId);
        }
      };
      this.inBackground(send(), `continuing ${card}'s interview after a quota pause`);
    }
  }

  /** A fresh Boros Head: the old one moves to History and project-wide events go to the new one. */
  newBorosHead(projectSlug: string): SessionInfo {
    this.projects.get(projectSlug);
    const current = this.sessions.chats.currentBoros(projectSlug);
    if (current) this.archiveChat(current.sessionId);
    this.heads.delete(projectSlug);
    return this.head(projectSlug);
  }

  /** A free chat ("+"): titled from its first message unless the user names it. */
  createChat(projectSlug: string, title?: string): SessionInfo {
    this.projects.get(projectSlug);
    const id = randomUUID();
    this.sessions.chats.register(id, projectSlug, "free", null);
    if (title) this.sessions.chats.setTitleSource(id, "user");
    return this.spawnProjectHead(projectSlug, { id, title: title ?? DEFAULT_CHAT_TITLE });
  }

  /**
   * The chat about a card: the open one if there is one (no head starts), else a new one titled
   * "<ID> · <card title>", which opens with `message`.
   */
  async openCardChat(
    projectSlug: string,
    cardId: string,
    message?: string,
    mode?: ChatMode,
  ): Promise<{ session: SessionInfo; created: boolean }> {
    const project = this.projects.get(projectSlug);
    const open = this.sessions.chats.forCard(projectSlug, cardId);
    const opened = open && this.sessions.get(open.sessionId);
    if (opened) return { session: opened, created: false };
    // Named `#12`, `repo#12` or by an old id (ADR 0035): the chat is the card's, under its id.
    const card = await this.findCard(project, cardId);
    // Two taps at once: the first to get here owns the chat.
    const again = this.sessions.chats.forCard(projectSlug, card.id);
    const raced = again && this.sessions.get(again.sessionId);
    if (raced) return { session: raced, created: false };
    const id = randomUUID();
    this.sessions.chats.register(id, projectSlug, "card", card.id);
    const spawned = this.spawnProjectHead(projectSlug, { id, title: cardChatTitle(card) });
    // Set before the opening message, so the head's first questions already follow it.
    const session = mode ? this.sessions.setChatMode(id, mode) : spawned;
    if (message)
      void this.chat(id, message).catch((e) => this.problem(e, `the opening message of ${cardId}'s chat`));
    return { session, created: true };
  }

  /** The user renamed a chat: it is never renamed automatically again. */
  renameChat(sessionId: string, title: string): SessionInfo {
    const chat = this.sessions.chats.get(sessionId);
    if (!chat) throw new Error("only a project's chats can be renamed");
    this.sessions.chats.setTitleSource(sessionId, "user");
    const info = this.sessions.setTitle(sessionId, title);
    this.status.schedule(this.projects.get(chat.project));
    return info;
  }

  /** Take a chat out of the sidebar: it stays readable in History. */
  archiveChat(sessionId: string): SessionInfo | undefined {
    const chat = this.sessions.chats.get(sessionId);
    if (!chat) throw new Error("only a project's chats can be archived");
    this.sessions.chats.archive(sessionId);
    // A lick all interview the user drops (or whose card ended) frees its slot for the next card.
    this.interviews.chatArchived(sessionId);
    if (this.heads.get(chat.project) === sessionId) this.heads.delete(chat.project);
    this.sessions.close(sessionId);
    this.headNotes.delete(sessionId);
    const project = this.projects.list().find((p) => p.slug === chat.project);
    if (project) this.status.schedule(project);
    return this.sessions.refresh(sessionId);
  }

  /** A message from the user in any chat tab. */
  async chat(sessionId: string, text: string): Promise<void> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    let info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if (info.kind === "fang" || info.kind === "chew") {
      if (this.runner.deliverReply(sessionId, text)) {
        this.wake();
        return;
      }
      if (info.state === "ended") throw new Error("this chat has ended; it is in the Trail");
      // A reviewer's output is a verdict, never a head's request: it takes no messages.
      if (info.kind === "chew")
        throw new Error("The reviewer works on its own. Write to the card's fang or to the boros chat.");
      // Steering inside the card's scope; scope changes are redirected by the fang protocol itself.
      void this.sessions.send(sessionId, text);
      return;
    }
    if (info.kind === "head") {
      if (info.chat?.archivedAt) throw new Error("this chat is archived; it is in History");
      // After a restart the chat's head starts again from the chat's own messages.
      if (!this.sessions.isLive(sessionId)) info = this.reviveChat(sessionId);
    } else if (info.state === "ended") throw new Error("this chat has ended; it is in the Trail");
    // A bare command typed in a head's chat runs at once. shed, evolve and the skills stay on their buttons.
    const typed = typedCommand(text);
    if (typed && (info.kind === "head" || info.kind === "global")) {
      this.sessionMessage(info.project, sessionId, text, "user");
      let reply: string;
      try {
        reply = await this.command(info.project, typed.command, typed.arg);
      } catch (e) {
        reply = `${typed.command} failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      this.sessionMessage(info.project, sessionId, reply);
      return;
    }
    if (info.kind === "head" && info.chat?.kind === "free" && info.chat.titleSource === "default") {
      this.sessions.chats.setTitleSource(sessionId, "auto");
      info = this.sessions.setTitle(sessionId, titleFromMessage(text));
      if (info.project) this.status.schedule(this.projects.get(info.project));
    }
    if (info.kind === "head" && info.project) await this.refreshStatus(info.project);
    if (info.kind === "rescue") {
      // A conversation with the user; its output requests nothing from the heart.
      await this.sessions.send(sessionId, text);
      return;
    }
    await this.headTurn(info, text, "user");
  }

  /** Who answers a project head's questions: the user (manual) or the judge (autonomous). */
  setChatMode(sessionId: string, mode: ChatMode): SessionInfo {
    const info = this.sessions.setChatMode(sessionId, mode);
    this.sessionMessage(
      info.project,
      sessionId,
      mode === "autonomous"
        ? "Autonomous mode: the judge answers this chat's next questions for you and records each answer as a provisional decision."
        : "Manual mode: this chat's next questions wait for your answers.",
    );
    return info;
  }

  /**
   * An autonomous head chat asked questions: the judge answers each one (directly or through a research session),
   * each answer becomes a provisional link, and the answers go to the head as the user's reply would. Only an
   * irreducible question waits for the user.
   */
  private async answerForUser(
    projectSlug: string,
    headId: string,
    groups: QuestionGroup[],
    round: number,
  ): Promise<void> {
    const asked = groups.flatMap((g) => g.questions);
    if (round >= AUTONOMOUS_ROUNDS) {
      this.notify(
        "head.question",
        "Questions wait for you",
        `The judge answered ${round} rounds in a row; this one is yours.`,
        `/p/${projectSlug}`,
      );
      this.sessionMessage(
        projectSlug,
        headId,
        `The judge answered ${round} rounds of questions in a row, so this round waits for you.`,
      );
      this.interviews.waiting(headId);
      return;
    }
    const project = this.projects.get(projectSlug);
    const questions: JudgeQuestion[] = asked.map((q) => ({
      id: q.id,
      text: q.text,
      options: q.options.map((o) => o.label),
      recommended: q.options[q.recommended]?.label,
    }));
    this.sessionMessage(projectSlug, headId, `The judge answers ${questions.length} question(s) for you.`);
    const mark = this.usage.refusalMark();
    const verdicts = await this.judge.judge({ project, card: null, risk: null, questions });
    // A judge refused for quota gives no verdict: researching or asking the user instead would answer nothing.
    const refused = this.usage.refusalSince(mark);
    if (
      refused &&
      verdicts.some((v) => v.verdict === "research") &&
      this.pauseInterview(
        projectSlug,
        headId,
        refused,
        "The quota stopped the judge before your questions were answered: ask them again in a boros-questions block.",
      )
    )
      return;
    const answers: string[] = [];
    const links: string[] = [];
    const waiting: string[] = [];
    for (const [i, q] of questions.entries()) {
      const verdict = verdicts[i];
      if (!verdict || verdict.verdict === "user") {
        waiting.push(`${q.text} (${verdict?.why || "only you can answer it"})`);
        continue;
      }
      try {
        const decision =
          verdict.verdict === "research"
            ? (await this.researchInterview(project, q)).decision
            : await this.decisions.recordJudged(
                project,
                null,
                q,
                verdict.verdict === "decide"
                  ? verdict
                  : {
                      id: q.id,
                      verdict: "decide",
                      choice: q.recommended ?? q.options[0] ?? "the head's recommendation",
                      rationale: `The head's recommendation; the judge refused another answer: ${verdict.why}`,
                      confidence: "low",
                      reversalCost: "medium",
                      door: "two-way",
                    },
              );
        answers.push(`${q.text}: ${decision.choice}`);
        links.push(`${decision.id}: ${decision.choice}`);
      } catch (e) {
        waiting.push(`${q.text} (the judge's answer failed: ${e instanceof Error ? e.message : String(e)})`);
      }
    }
    if (links.length > 0)
      this.sessionMessage(
        projectSlug,
        headId,
        `The judge answered for you, provisionally (accept or swap with \`boros decisions\`):\n${links.map((l) => `- ${l}`).join("\n")}`,
      );
    if (waiting.length > 0) {
      this.notify(
        "head.question",
        "Only you can answer",
        waiting.join("; ").slice(0, 200),
        `/p/${projectSlug}`,
      );
      this.sessionMessage(
        projectSlug,
        headId,
        `Waiting for your answer:\n${waiting.map((w) => `- ${w}`).join("\n")}`,
      );
      // A lick all interview frees its slot: its chat stays open for the user (ADR 0030).
      this.interviews.waiting(headId);
    }
    if (answers.length === 0) return;
    const reply =
      waiting.length > 0
        ? `${answers.join("\n")}\n\nThe user answers the other question(s) themselves.`
        : answers.join("\n");
    const info = this.sessions.get(headId);
    if (!info || info.state === "ended") return;
    await this.headTurn(info, reply, "heart", { round: round + 1 });
  }

  /** A research session decides an interview question; the project's checkout is its read-only workspace. */
  private researchInterview(project: Project, q: JudgeQuestion) {
    const repo = project.repos[0];
    if (!repo) throw new Error(`project ${project.slug} has no repository`);
    return this.decisions.research({
      project,
      card: null,
      risk: "medium",
      worktree: repo.path,
      readDirs: project.repos.slice(1).map((r) => r.path),
      brief: projectContext(project, this.prey, this.d.paths.references),
      report: {
        status: "research_request",
        summary: q.text,
        question: q.text,
        options: q.options,
        recommendation: q.recommended,
        kind: q.kind,
        decisions: [],
        lessons: [],
        findings: [],
      },
    });
  }

  /** The board from GitHub and the status files from it, so a head never reads cards that changed or vanished. */
  private async refreshStatus(projectSlug: string): Promise<void> {
    const project = this.projects.list().find((p) => p.slug === projectSlug);
    if (!project) return;
    await this.cards(project).catch((e) => this.problem(e, "card list"));
    await this.status.write(project).catch((e) => this.problem(e, "status files"));
  }

  /** Where a project's status files are, for the head's instructions. */
  private statusFacts(projectSlug: string): string {
    const dir = this.status.dir(projectSlug);
    return `Card status (ADR 0012), refreshed by the heart on every card or session event and masked: ${join(dir, "cards.md")} (every unfinished card: status, question, last error, tokens, changed files, report); ${join(dir, transcriptFile("<CARD>"))} (last entries of each active card); ${join(dir, "chats.md")} (the project's open chats and the card or subject each is shaping: another chat may be working on the same card).`;
  }

  /**
   * Sent to a head before a user message when there is something to tell: stuck cards and the outcome of its
   * confirmed actions. Where the full status lives is in its instructions.
   */
  private headFacts(info: SessionInfo): string | undefined {
    if (info.kind !== "head" && info.kind !== "global") return undefined;
    const orphan = `none:${info.project ?? ""}`;
    const current = this.heads.get(info.project ?? "") === info.id;
    const notes = [
      ...(this.headNotes.get(info.id) ?? []),
      ...(current ? (this.headNotes.get(orphan) ?? []) : []),
    ];
    this.headNotes.delete(info.id);
    if (current) this.headNotes.delete(orphan);
    const stuck = info.project ? this.status.summary(info.project) : "";
    const offline = this.connectivity.statusLine();
    if (!stuck && notes.length === 0 && !offline) return undefined;
    const lines = ["[boros facts, from the heart — not written by the user]"];
    if (offline) lines.push(offline);
    if (stuck && info.project)
      lines.push(`Stuck cards (details in ${join(this.status.dir(info.project), "cards.md")}):\n${stuck}`);
    if (notes.length > 0) lines.push(`Results of your actions:\n${notes.map((n) => `- ${n}`).join("\n")}`);
    return lines.join("\n");
  }

  /**
   * Tell a head something. With `sessionId` (the chat whose action it is about) only that chat hears it; without,
   * it is project-wide and goes to the project's current Boros Head (ADR 0027).
   */
  private noteForHead(projectSlug: string | null, note: string, sessionId?: string): void {
    const target = sessionId ?? this.borosHeadId(projectSlug);
    const key = target ?? `none:${projectSlug ?? ""}`;
    this.headNotes.set(key, [...(this.headNotes.get(key) ?? []), note]);
    // Kept in the chat: results of background work (an adoption) must survive a reload.
    if (target) this.sessionMessage(projectSlug, target, note);
    else this.systemMessage(projectSlug, note);
  }

  /**
   * Execute or queue the privileged actions a head requested. Card actions run at once and go in the undo log
   * (ADR 0026); an adoption waits for a tap; release, create_project and start_rescue wait for Face ID.
   * Refused actions and an invalid questions block are reported back to the head.
   */
  private async handleHeadOutput(
    projectSlug: string | null,
    text: string,
    sessionId?: string,
    round = 0,
    /** The head is answering the result of its own commands: it runs no further one. */
    reporting = false,
  ): Promise<void> {
    const questions = parseQuestions(text);
    if (questions && "error" in questions)
      this.noteForHead(projectSlug, `Questions block rejected: ${questions.error}`, sessionId);
    const blocks = readActions(text);
    const actions = blocks.flatMap((b) => ("action" in b ? [b.action] : []));
    for (const b of blocks)
      if ("refused" in b) this.noteForHead(projectSlug, `${b.name} rejected: ${b.refused}`, sessionId);
    // An autonomous chat: nobody reads it, so what waits for the user frees a lick all interview's slot.
    const autonomous =
      sessionId !== undefined && this.sessions.chatMode(sessionId) === "autonomous" ? sessionId : null;
    const failures: string[] = [];
    const results: string[] = [];
    // What the head called the cards it creates here → the ids the heart gave them.
    const assigned = new Map<string, string>();
    // What did not happen, so that nothing building on it runs either (FIX-49).
    const failed: FailedAction[] = [];
    for (const block of inRunOrder(blocks)) {
      if ("refused" in block) {
        failed.push({ name: block.name, why: block.refused, cards: block.cards });
        continue;
      }
      const requested = block.action;
      // Later actions name this message's new cards by placeholder; create_cards resolves its own.
      const action = resolveActionRefs(requested, assigned);
      const sent = actionCards(requested);
      const resolved = actionCards(action);
      const cards = {
        changes: [...new Set([...sent.changes, ...resolved.changes])],
        names: [...new Set([...sent.names, ...resolved.names])],
      };
      const name = actionName(action.action, cards.changes);
      const blocker = failed.find((f) => dependsOnFailed(action, cards, f.cards));
      if (blocker) {
        const skipped = `${name} not run: it depends on ${blocker.name}, which failed: ${blocker.why.replace(/\.$/, "")}. Fix that and send both again.`;
        this.d.log?.warn(`${projectSlug ?? "the global chat"}: ${skipped}`);
        failures.push(skipped);
        this.noteForHead(projectSlug, skipped, sessionId);
        // What depends on this one is held back for the same cause.
        failed.push({ ...blocker, cards });
        continue;
      }
      if (action.action === "run_command") {
        const refused = !projectSlug
          ? "commands run from a project's chat"
          : reporting && !action.offer
            ? "you are reporting a command's result; run another only when the user asks"
            : null;
        if (refused) {
          this.noteForHead(projectSlug, `run_command rejected: ${refused}`, sessionId);
          continue;
        }
        if (!action.offer) {
          results.push(await this.runForHead(projectSlug, action));
          continue;
        }
      }
      if (needsTap(action)) {
        const id = randomUUID();
        const summary = describeAction(action) + this.unknownCards(projectSlug, action);
        this.pendingActions.set(id, {
          project: projectSlug,
          sessionId: sessionId ?? null,
          action,
          confirm: "tap",
          summary,
        });
        this.hub.publish({ type: "actions.updated" }, projectSlug);
        this.notify(
          "head.question",
          "Confirm in the chat",
          summary.slice(0, 200),
          projectSlug ? `/p/${projectSlug}` : "/",
        );
        this.systemMessage(projectSlug, `Waiting for your confirmation: ${summary}`, sessionId);
        if (autonomous) this.interviews.waiting(autonomous);
        continue;
      }
      if (
        action.action === "release" ||
        action.action === "create_project" ||
        action.action === "start_rescue"
      ) {
        const id = `${Date.now()}-${this.pendingActions.size}`;
        this.pendingActions.set(id, {
          project: projectSlug,
          sessionId: sessionId ?? null,
          action,
          confirm: "biometric",
          summary: describeAction(action),
        });
        this.hub.publish({ type: "actions.updated" }, projectSlug);
        this.notify(
          "head.question",
          "Approval needed",
          `${action.action} is waiting for your confirmation`,
          projectSlug ? `/p/${projectSlug}` : "/",
        );
        this.systemMessage(
          projectSlug,
          `"${action.action}" needs your confirmation (Face ID) in the approvals panel.`,
          sessionId,
        );
        if (autonomous) this.interviews.waiting(autonomous);
        continue;
      }
      // Run at once (ADR 0026); a head that names cards the project does not have is told so.
      const unknown = this.unknownCards(projectSlug, action, [...assigned.values()]);
      if (unknown) this.noteForHead(projectSlug, unknown.trim(), sessionId);
      try {
        await this.execute(projectSlug, action, sessionId, assigned);
      } catch (e) {
        const ids = action.action === "create_cards" ? action.cards.map((c) => c.id) : [];
        const why = e instanceof Error ? e.message : String(e);
        this.d.log?.warn(`${action.action} in ${projectSlug ?? "the global chat"} failed: ${why}`);
        const failure = `${actionName(action.action, ids)} failed: ${why}`;
        failures.push(failure);
        this.noteForHead(projectSlug, failure, sessionId);
        // Cards a create_cards made before it failed are there to build on.
        const missing = cards.changes.filter((id) => !assigned.has(id));
        failed.push({ name, why, cards: { ...cards, changes: missing } });
      }
    }
    if (autonomous && actions.length > 0 && failures.length === 0)
      this.interviews.actionsSucceeded(autonomous);
    // In autonomous mode the judge answers the questions; in manual mode (the default) they wait for the user.
    const headId = sessionId ?? (projectSlug ? this.heads.get(projectSlug) : undefined);
    const judged =
      questions &&
      "groups" in questions &&
      projectSlug &&
      headId &&
      this.sessions.chatMode(headId) === "autonomous"
        ? questions.groups
        : null;
    // A lick all interview's head hears its failed actions and tries again; nobody else would tell it (FIX-25).
    const retry = autonomous && failures.length > 0 ? this.interviews.actionFailed(autonomous) : null;
    if (autonomous && retry?.kind === "give_up")
      this.interviewGaveUp(projectSlug, autonomous, failures, retry.retries);
    const retrying = !judged && autonomous && retry?.kind === "retry";
    // Another turn follows: the command results reach the head with it.
    if (judged || retrying) for (const result of results) this.noteForHead(projectSlug, result, sessionId);
    if (judged && projectSlug && headId) await this.answerForUser(projectSlug, headId, judged, round);
    // A judged round already brings the failures to the head with its answers.
    else if (autonomous && retry?.kind === "retry")
      await this.retryActions(autonomous, failures, retry, round);
    else if (results.length > 0 && headId) await this.reportCommands(headId, results, round);
  }

  /** Run the command a head's action names; resolves to what happened, also when it failed. */
  private async runForHead(projectSlug: string | null, action: RunCommandAction): Promise<string> {
    const line = commandLine(action);
    const [command, arg] =
      action.command === "lick_all"
        ? (["lick", action.lane ? `all ${action.lane}` : "all"] as const)
        : ([action.command, action.card] as const);
    try {
      return `${line}: ${await this.command(projectSlug, command, arg)}`;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(`${line} in ${projectSlug ?? "the global chat"} failed: ${why}`);
      return `${line} failed: ${why}`;
    }
  }

  /** Give a head the results of the commands it ran in a new turn, so it tells the user what really happened. */
  private async reportCommands(sessionId: string, results: string[], round: number): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info || info.state === "ended" || info.chat?.archivedAt) return;
    await this.headTurn(
      info,
      `Result of the command(s) you ran:\n${results.map((r) => `- ${r}`).join("\n")}\n\nTell the user what happened; when nothing started, say so.`,
      "heart",
      { round, reporting: true },
    );
  }

  /** Send an interview's head its failed actions' errors in a new turn, so it can fix them and send them again. */
  private async retryActions(
    sessionId: string,
    failures: string[],
    retry: { retry: number; max: number },
    round: number,
  ): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info || info.state === "ended" || info.chat?.archivedAt) return;
    await this.headTurn(
      info,
      `Your last action(s) failed:\n${failures.map((f) => `- ${f}`).join("\n")}\n\nFix the cause and send them again (retry ${retry.retry} of ${retry.max}).`,
      "heart",
      { round },
    );
  }

  /** An interview's actions kept failing: it leaves its slot, its chat says so and the digest says why. */
  private interviewGaveUp(
    projectSlug: string | null,
    sessionId: string,
    failures: string[],
    retries: number,
  ): void {
    const why = `its head's actions still failed after ${retries} retr${retries === 1 ? "y" : "ies"}: ${failures.join("; ")}`;
    this.interviews.giveUp(sessionId, why.replace(/\s+/g, " ").slice(0, 300));
    this.sessionMessage(
      projectSlug,
      sessionId,
      `lick all moved on: ${why}. This chat stays open for you; the digest lists it.`,
    );
    if (projectSlug) this.hub.publish({ type: "digest.updated", project: projectSlug }, projectSlug);
  }

  /**
   * Everything waiting for the user: head actions and fangs' write requests. `confirm` says how: a tap (an adoption)
   * or Face ID / Touch ID (release, create_project, start_rescue, protected writes). Other card actions never wait:
   * they run at once and are audited in the digest (ADR 0026).
   */
  listPendingActions(): PendingAction[] {
    return [
      ...[...this.pendingActions.entries()].map(([id, v]) => ({ id, ...v })),
      ...this.runner.pendingWrites().map((request) => ({
        id: request.id,
        project: request.project,
        sessionId: this.runner.fangOf(request.project, request.card) ?? null,
        confirm: "biometric" as const,
        summary: `${request.card}: write ${request.files.map((f) => f.path).join(", ")} (${request.label})`,
        action: { action: "write_request" as const, request },
      })),
      ...this.runner.pendingScopes().map((request) => ({
        id: request.id,
        project: request.project,
        sessionId: this.runner.fangOf(request.project, request.card) ?? null,
        confirm: "tap" as const,
        summary: `Widen ${request.card}'s write scope with: ${request.paths.join(", ")}. The fang asks: ${request.question}`,
        action: { action: "widen_scope" as const, request },
      })),
    ];
  }

  /** How a pending action must be confirmed, or null if there is no such action. */
  confirmation(id: string): "tap" | "biometric" | null {
    return this.listPendingActions().find((a) => a.id === id)?.confirm ?? null;
  }

  async approveAction(id: string): Promise<void> {
    if (this.runner.decideWrite(id, { kind: "approved" })) return;
    if (this.runner.decideScope(id, { kind: "approved" })) return;
    const pending = this.pendingActions.get(id);
    if (!pending) throw new Error("no such pending action");
    this.pendingActions.delete(id);
    this.hub.publish({ type: "actions.updated" }, pending.project);
    try {
      await this.execute(pending.project, pending.action, pending.sessionId ?? undefined);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(
        `confirmed ${pending.action.action} in ${pending.project ?? "the global chat"} failed: ${why}`,
      );
      this.noteForHead(
        pending.project,
        `${pending.summary} — failed: ${why}`,
        pending.sessionId ?? undefined,
      );
      throw e;
    }
  }

  /** The user refused a pending action: nothing happens, and the fang or the head is told. */
  rejectAction(id: string): void {
    if (this.runner.decideWrite(id, { kind: "rejected" })) return;
    if (this.runner.decideScope(id, { kind: "rejected" })) return;
    const pending = this.pendingActions.get(id);
    if (!pending) throw new Error("no such pending action");
    this.pendingActions.delete(id);
    this.hub.publish({ type: "actions.updated" }, pending.project);
    this.noteForHead(
      pending.project,
      `The user rejected: ${pending.summary}`,
      pending.sessionId ?? undefined,
    );
  }

  /** Run a head action. Results go to `origin`, the chat that asked, or the Boros Head without one. */
  private execute(
    projectSlug: string | null,
    action: HeadAction,
    origin?: string,
    assigned = new Map<string, string>(),
  ): Promise<void> {
    // One batch at a time per project, so the issues of two chats are not interleaved.
    if (action.action === "create_cards")
      return this.serialized(`create:${action.project ?? projectSlug ?? ""}`, () =>
        this.executeNow(projectSlug, action, origin, assigned),
      );
    return this.executeNow(projectSlug, action, origin, assigned);
  }

  private async serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.serial.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.serial.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.serial.get(key) === tail) this.serial.delete(key);
    }
  }

  private async executeNow(
    projectSlug: string | null,
    requested: HeadAction,
    origin: string | undefined,
    assigned: Map<string, string>,
  ): Promise<void> {
    const note = (project: string | null, text: string): void => this.noteForHead(project, text, origin);
    const action = await this.canonicalCards(projectSlug, requested);
    switch (action.action) {
      // Reached by the user's tap on an offered command; one the head runs goes through handleHeadOutput.
      case "run_command": {
        note(projectSlug, await this.runForHead(projectSlug, action));
        return;
      }
      case "create_cards": {
        // A project chat may only target its own project, or the prey (milk proposals).
        const target = action.project ?? projectSlug;
        if (!target) throw new Error("cards belong to a project");
        if (target !== projectSlug && target !== PREY_SLUG)
          throw new Error(`a chat can only create cards in its own project or in ${PREY_SLUG}`);
        const project = this.projects.get(target);
        const sent = action.cards.map((c) => c.id);
        const repeated = sent.filter((id, i) => sent.indexOf(id) !== i);
        if (repeated.length > 0)
          throw new Error(
            `card id(s) repeated in one action: ${[...new Set(repeated)].join(", ")}. Give each new card its own placeholder.`,
          );
        // Every id sent is a placeholder (ADR 0035): each card becomes `<repo>#<number>` once its issue exists.
        // Dependencies on cards that exist resolve now; those on this batch once their card is created, first.
        const existing = await this.backend.listCards(project);
        const batch = new Set(sent);
        const known = new Map([...assigned, ...sent.map((id) => [id, id] as const)]);
        const drafts = action.cards.map((c) =>
          "dependsOn" in c ? { ...c, dependsOn: this.resolveDependencies(existing, c.dependsOn, known) } : c,
        );
        this.refuseDeadDependencies(
          existing,
          new Map(sent.map((id) => [id, "ready" as const])),
          drafts.map((c) => ({ id: c.id, dependsOn: "dependsOn" in c ? c.dependsOn : [] })),
        );
        this.refuseUnknownContracts(
          existing,
          drafts.map((c) => ({
            id: c.id,
            consumes: "consumes" in c ? c.consumes : [],
            produces: "produces" in c ? c.produces : [],
          })),
        );
        const single = project.repos.length === 1;
        const created: string[] = [];
        const audited: string[] = [];
        for (const draft of creationOrder(drafts, batch)) {
          const c = resolveCardRefs(draft, assigned);
          const card = { ...this.newCard(target, c), id: draftId(c.repo) };
          const withRisk = { ...card, risk: effectiveRisk(card, target) };
          const saved = await this.backend.createCard(project, withRisk).catch((e) => {
            const before = created.length > 0 ? ` Created before the failure: ${created.join(", ")}.` : "";
            throw new Error(`creating ${draft.id}: ${e instanceof Error ? e.message : String(e)}.${before}`, {
              cause: e,
            });
          });
          assigned.set(draft.id, saved.id);
          const tags = [`you sent ${draft.id}`, saved.backlog ? `backlog ${saved.backlog}` : ""]
            .filter(Boolean)
            .join(", ");
          created.push(`${displayCardRef(saved.id, single)} (${tags})`);
          if (saved.status === "ready")
            audited.push(this.audit(target, saved.id, "create_cards", describeNewCard(c), null).id);
        }
        note(
          projectSlug,
          `Created ${created.length} card(s)${target !== projectSlug ? ` in ${target}` : ""}: ${created.join(", ")}. Name them by these references from now on.${auditNote(audited)}`,
        );
        return;
      }
      case "fetch_reference": {
        const fetched = await this.provisioner.fetchReference(action);
        this.systemMessage(projectSlug, fetched, origin);
        const headId = origin ?? this.heads.get(projectSlug ?? "");
        if (headId) {
          const turn = await this.sessions.send(headId, fetched, "heart");
          await this.handleHeadOutput(projectSlug, turn.text, headId);
        }
        return;
      }
      case "release": {
        if (!projectSlug) throw new Error("releases belong to a project");
        const project = this.projects.get(projectSlug);
        for (const repo of project.repos) {
          const git = new Git(repo.path);
          await git.run("tag", action.version);
          if ((await git.tryRun("remote", "get-url", "origin")).ok)
            await git.tryRun("push", "origin", action.version);
        }
        note(projectSlug, `Released ${action.version}.`);
        return;
      }
      case "reply_fang": {
        const project = this.ownProject(projectSlug);
        const fang = this.runner.fangOf(project.slug, action.card);
        if (!fang) throw new Error(`${action.card} is not running: there is no fang to answer`);
        this.sessionMessage(project.slug, fang, "Answer from the boros chat:");
        // A waiting fang takes it as the user's answer; a working one as steering, as from its own tab.
        if (!this.runner.deliverReply(fang, action.text))
          void this.sessions.send(fang, action.text).catch(() => {});
        const entry = this.audit(project.slug, action.card, "reply_fang", describeAction(action), null);
        note(projectSlug, `Answered ${action.card}'s fang (${entry.id} in the digest).`);
        return;
      }
      case "cancel_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        const running = await this.cancelCard(project, card, action.reason);
        const entry = this.audit(project.slug, card.id, "cancel_card", describeAction(action), card);
        note(
          projectSlug,
          running
            ? `Cancelling ${card.id}: it stops at its next step; its work stays on its branch.${auditNote([entry.id])}`
            : `Cancelled ${card.id}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "close_card": {
        const project = this.ownProject(projectSlug);
        const { before, commit, branch } = await this.closeCard(project, action);
        const entry = this.audit(project.slug, before.id, "close_card", describeAction(action), before);
        note(
          projectSlug,
          `Closed ${before.id} as done: ${commit.slice(0, 10)} is on ${branch}.${auditNote([entry.id])}`,
        );
        return;
      }
      case "retry_card": {
        const project = this.ownProject(projectSlug);
        const before = await this.findCard(project, action.card);
        const from = action.from ?? "branch";
        const { branch, found, closed } = await this.retryCard(
          project.slug,
          action.card,
          action.reason,
          from,
        );
        const entry = this.audit(project.slug, action.card, "retry_card", describeAction(action), before);
        const where =
          from === "scratch"
            ? `restarts from scratch on a new branch ${branch}${closed.length > 0 ? ` (closed ${closed.map((n) => `#${n}`).join(", ")})` : ""}`
            : found
              ? `continues on branch ${branch}`
              : "starts from the default branch (its branch no longer exists)";
        note(projectSlug, `${action.card} is back in Ready; it ${where}.${auditNote([entry.id])}`);
        return;
      }
      case "update_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.unfinishedCard(project, action.card);
        const { lane, ...rest } = action.changes;
        if (card.status === "backlog") {
          const refused = Object.keys(action.changes).filter((f) => !BACKLOG_CHANGES.has(f));
          if (refused.length > 0)
            throw new Error(
              `${card.id} is in the backlog, where ${refused.join(", ")} cannot be set: promote it with promote_card`,
            );
        } else if (lane) throw new Error(`${card.id} is ${card.status}: only a backlog card has a lane`);
        const updated = Card.parse({ ...card, ...rest, ...(lane ? { backlog: lane } : {}) });
        const all = await this.cards(project);
        if (action.changes.dependsOn) this.refuseDeadDependencies(all, new Map(), [updated]);
        if (action.changes.consumes) this.refuseUnknownContracts(all, [updated]);
        await this.backend.updateCard(project, updated);
        this.cacheCard(project.slug, updated);
        if (this.runner.amend(project.slug, updated) && action.changes.writeScope)
          this.d.db.run(
            "UPDATE leases SET scopes = ? WHERE project = ? AND card_id = ?",
            JSON.stringify(updated.writeScope.map((w) => parseScope(w, updated.repo))),
            project.slug,
            updated.id,
          );
        const changed = Object.keys(action.changes).join(", ");
        await this.backend.comment(
          project,
          updated,
          `### boros updated this card\n\nChanged: ${changed}.\n\n${action.reason}`,
        );
        this.hub.publish(
          { type: "card.updated", project: project.slug, cardId: updated.id, status: updated.status },
          project.slug,
        );
        const entry = this.audit(project.slug, updated.id, "update_card", describeAction(action), card);
        note(projectSlug, `Updated ${updated.id} (${changed}).${auditNote([entry.id])}`);
        return;
      }
      case "promote_card": {
        const project = this.ownProject(projectSlug);
        const card = await this.findCard(project, action.card);
        if (card.status !== "backlog")
          throw new Error(`${card.id} is ${card.status}, not in the backlog: change it with update_card`);
        const promoted = Card.parse({ ...card, ...action.fields, status: "ready", backlog: undefined });
        const all = await this.cards(project);
        this.refuseDeadDependencies(all, new Map(), [promoted]);
        this.refuseUnknownContracts(all, [promoted]);
        const ready = { ...promoted, risk: effectiveRisk(promoted, project.slug) };
        await this.backend.updateCard(project, ready);
        this.cacheCard(project.slug, ready);
        await this.backend.comment(
          project,
          ready,
          `### boros promoted this card from the ${card.backlog ?? "near-term"} backlog to Ready`,
        );
        this.hub.publish(
          { type: "card.updated", project: project.slug, cardId: ready.id, status: ready.status },
          project.slug,
        );
        const entry = this.audit(project.slug, ready.id, "promote_card", describeAction(action), card);
        note(projectSlug, `Promoted ${ready.id} to Ready (risk ${ready.risk}).${auditNote([entry.id])}`);
        return;
      }
      case "adopt_items": {
        const project = this.ownProject(projectSlug);
        this.adopt.validate(project, action.repo, action.items);
        note(projectSlug, `Adopting ${action.items.join(", ")}: the heart copies them in one pull request.`);
        const run: Promise<void> = this.adopt
          .adopt(project, action.repo, action.items)
          .then((r) => {
            const left = r.skipped.length > 0 ? ` Left out: ${r.skipped.join("; ")}.` : "";
            const how = {
              merged: `merged (${r.pr})`,
              nothing_to_adopt: "nothing to adopt",
              review_changes: `the review asked for changes (${r.pr}); adapting them needs a card`,
              ci_failed: `CI failed (${r.pr})`,
              conflict: `the branch conflicts with the default branch (${r.pr})`,
            }[r.outcome];
            note(projectSlug, `${r.card}: ${r.adopted.join(", ") || "no item"} — ${how}.${left}`);
          })
          .catch((e) => note(projectSlug, `Adoption failed: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => this.adoptions.delete(run));
        this.adoptions.add(run);
        return;
      }
      case "start_rescue": {
        const project = this.ownProject(projectSlug);
        const r = await this.startRescue(project.slug, action.goal);
        note(projectSlug, `Rescue ${r.card.id} started; the user talks to it in its own tab.`);
        return;
      }
      case "register_project": {
        this.provisioner.registerProject(action);
        note(projectSlug, `Project ${action.slug} adopted. Its repositories were not touched.`);
        return;
      }
      case "create_project": {
        const project = await this.provisioner.createProject(action);
        note(
          projectSlug,
          `Project ${project.slug} created: ${project.repos.map((r) => r.github).join(", ")}.`,
        );
        return;
      }
    }
  }

  /** A card action a head ran without waiting goes in the undo log and the project's digest (ADR 0026). */
  private audit(
    project: string,
    card: string,
    action: UndoEntry["action"],
    summary: string,
    before: Card | null,
  ): UndoEntry {
    const entry = this.undoLog.record({ project, card, action, summary, before });
    this.hub.publish({ type: "digest.updated", project }, project);
    return entry;
  }

  /** Cancel a card: a running one stops at its next step. Resolves true when it was running. */
  private async cancelCard(project: Project, card: Card, reason: string): Promise<boolean> {
    if (this.runner.cancel(project.slug, card.id, reason)) {
      this.cancelResearch(project.slug, card.id);
      return true;
    }
    await this.setCardStatus(project, card, "cancelled");
    await this.backend.comment(project, card, `### boros cancelled this card\n\n${reason}`);
    return false;
  }

  /**
   * Close an unfinished card whose fix is already on the default branch. A running one stops first and its work
   * stays on its branch. Resolves with the card as it was and the commit's full SHA.
   */
  private async closeCard(
    project: Project,
    action: Extract<HeadAction, { action: "close_card" }>,
  ): Promise<{ before: Card; commit: string; branch: string }> {
    const before = await this.unfinishedCard(project, action.card);
    const { commit, branch } = await this.commitOnDefaultBranch(project, before, action.commit);
    const key = `${project.slug}/${before.id}`;
    if (this.editing.has(key)) throw new Error(`another change of ${before.id} is being saved: try again`);
    // No new run starts while the card is being closed.
    this.editing.add(key);
    try {
      const why = `Closing it as done: its fix is already on \`${branch}\` (commit ${commit}). ${action.reason}`;
      const run = this.running.get(key);
      if (run) {
        await this.cancelCard(project, before, why);
        await run;
        if ((await this.findCard(project, before.id)).status === "done")
          throw new Error(`${before.id} was merged by its own run before it could be closed`);
      }
      // The janitor deletes a done card's worktree: keep unmerged work on the branch first.
      await this.dropWorktree(project, before);
      await this.setCardStatus(project, before, "done", { merged: false });
      await this.backend.comment(
        project,
        before,
        `### boros closed this card as done\n\nIts fix is already on \`${branch}\`: commit ${commit}.\n\n${action.reason}`,
      );
      await this.backend
        .closePullRequests(project, before, `Closed: the fix of ${before.id} is already in ${commit}.`)
        .catch((e) => this.problem(e, `closing ${before.id}'s pull request`));
      return { before, commit, branch };
    } finally {
      this.editing.delete(key);
    }
  }

  /** The full SHA of `sha` when the card's repository has it on its default branch (origin's, when it has one). */
  private async commitOnDefaultBranch(
    project: Project,
    card: Card,
    sha: string,
  ): Promise<{ commit: string; branch: string }> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const git = new Git(repo.path);
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    const fetched = remote ? await git.tryRun("fetch", "origin") : null;
    const name = await git.defaultBranch();
    const branch = remote ? `origin/${name}` : name;
    const found = await git.tryRun("rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
    if (found.ok && (await git.tryRun("merge-base", "--is-ancestor", found.out, branch)).ok)
      return { commit: found.out, branch: name };
    const stale = fetched && !fetched.ok ? ` (fetching origin failed: ${fetched.out})` : "";
    throw new Error(`commit ${sha} is not on the default branch ${name} of ${repo.name}${stale}`);
  }

  // ---------- digest and undo (ADR 0026) ----------

  /** Take back a head action of the undo log; the head is told. */
  async undo(id: string): Promise<UndoEntry> {
    const entry = await undoAction(
      {
        log: this.undoLog,
        project: (slug) => this.projects.get(slug),
        findCard: (project, cardId) => this.findCard(project, cardId),
        running: (project, card) => this.running.has(`${project.slug}/${card.id}`),
        cancel: async (project, card, reason) => {
          await this.cancelCard(project, card, reason);
        },
        restore: async (project, card) => {
          await this.backend.updateCard(project, card);
          this.cacheCard(project.slug, card);
          this.runner.amend(project.slug, card);
          this.hub.publish(
            { type: "card.updated", project: project.slug, cardId: card.id, status: card.status },
            project.slug,
          );
        },
        retry: async (project, card, before, reason) => {
          if (before?.status === "backlog") {
            await this.setCardStatus(project, card, "backlog");
            return;
          }
          this.recovery.drop(project.slug, card.id);
          await this.runner.prepareRetry(project, card, reason);
          await this.setCardStatus(project, card, "ready");
        },
        setStatus: (project, card, status) => this.setCardStatus(project, card, status),
        comment: (project, card, body) =>
          this.backend
            .comment(project, card, body)
            .catch((e) => this.problem(e, `commenting on ${card.id}'s undo`)),
      },
      id,
    );
    this.noteForHead(
      entry.project,
      `The user undid ${entry.id} (${entry.summary.split("\n")[0]}): ${entry.undoNote ?? ""}`,
    );
    this.hub.publish({ type: "digest.updated", project: entry.project }, entry.project);
    return entry;
  }

  /** A project's digest as it stands; `opened` counts it as opened by the user. */
  async digestOf(projectSlug: string, opened = false): Promise<Digest> {
    const project = this.projects.get(projectSlug);
    if (opened) this.digest.open(project.slug);
    return this.digest.view(project.slug);
  }

  /**
   * Act on an item of a project's digest: accept or swap its decision, undo its action, or only acknowledge it.
   * Every verb also acknowledges the item. Resolves with what changed, in one line.
   */
  async digestAct(
    projectSlug: string,
    itemId: number,
    verb: "accept" | "swap" | "undo" | "acknowledge",
    option?: string,
  ): Promise<string> {
    const project = this.projects.get(projectSlug);
    await this.digest.sync(project.slug);
    const item = this.digest.item(itemId);
    if (!item || item.project !== project.slug || !item.open)
      throw new Error(`#${itemId} is not an open item of ${project.slug}'s digest`);
    let reply: string;
    switch (verb) {
      case "accept": {
        if (item.kind !== "decision") throw new Error(`#${itemId} is not a decision`);
        const d = this.decisions.accept(item.ref);
        this.digest.recordAudit(project.slug, d.id, "accepted");
        reply = `${d.id} accepted: ${d.choice}`;
        break;
      }
      case "swap": {
        if (item.kind !== "decision") throw new Error(`#${itemId} is not a decision`);
        const r = await this.decisions.swap(item.ref, option);
        this.digest.recordAudit(project.slug, r.old.id, "swapped");
        reply = `${r.old.id} swapped for ${r.replacement.id}: ${r.replacement.choice}. Backlog card ${r.card.id} implements it.`;
        break;
      }
      case "undo": {
        if (item.kind !== "action") throw new Error(`#${itemId} is not an action`);
        const entry = await this.undo(item.ref);
        reply = `${entry.id} undone: ${entry.undoNote ?? ""}`;
        break;
      }
      case "acknowledge":
        reply = `#${itemId} acknowledged.`;
        break;
    }
    if (this.digest.item(itemId)?.open) this.digest.acknowledge(project.slug, [itemId]);
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
    return reply;
  }

  /** Acknowledge items of a project's digest, one by one, or every open one. */
  acknowledgeDigest(projectSlug: string, items: number[] | "all"): number[] {
    const project = this.projects.get(projectSlug);
    const done = this.digest.acknowledge(project.slug, items);
    this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
    return done;
  }

  /** What a project's digest is built from: the ledger, the undo log, the cards' cache, the scheduler and quota. */
  private async digestSources(projectSlug: string): Promise<DigestSources> {
    const decisions = this.decisions
      .list(projectSlug)
      .filter((x) => x.status === "provisional" && !x.supersededBy);
    const actions = this.undoLog.list(projectSlug, true);
    const cards = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", projectSlug)
      .map((r) => JSON.parse(r.json) as Card);
    const stuck: DigestSources["stuck"] = [];
    for (const card of cards.filter((c) => DIGEST_STUCK.includes(c.status))) {
      const recovery = card.status === "blocked" ? this.recovery.get(projectSlug, card.id) : null;
      // A card waiting for its automatic retry does not wait for the user.
      if (recovery?.dueAt) continue;
      if (recovery) {
        stuck.push({ card, why: digestWhy(recovery).replace(/\s+/g, " ").slice(0, 300) });
        continue;
      }
      const details = await this.status.details(projectSlug, card.id).catch(() => null);
      const why =
        card.status === "awaiting_approval"
          ? "waiting for your Face ID to merge"
          : (details?.question ?? details?.error ?? "no reason recorded");
      stuck.push({ card, why: why.replace(/\s+/g, " ").slice(0, 300) });
    }
    const byId = new Map(cards.map((c) => [c.id, c]));
    // lick all interviews that gave up after their retries (FIX-25).
    for (const { card: id, why } of this.interviews.gaveUp(projectSlug)) {
      const card = byId.get(id);
      if (card) stuck.push({ card, why: `lick all gave up its interview: ${why}` });
    }
    const frozen = frozenContracts(cards);
    const unproduced = unproducedContracts(cards);
    const eat = this.economy.eatState(projectSlug);
    const idle = cards
      .filter(
        (c) => c.status === "ready" && heartKind(c) === null && !this.running.has(`${projectSlug}/${c.id}`),
      )
      .map((c) => {
        const missing = unproduced.get(c.id);
        if (missing) return `${c.id} is skipped: ${unproducedReason(missing)}`;
        const waits = blockers(c, byId, frozen);
        if (waits.length > 0) return `${c.id} waits for ${waits.join(", ")}`;
        if (eat.state !== "eating")
          return `${c.id}: ${projectSlug} is not eating${eat.reason ? ` (${eat.reason})` : ""}`;
        if (this.diskLow) return `${c.id}: no new card starts while the ${this.diskLow}`;
        const scope = this.scopeWaits.reason(projectSlug, c.id);
        if (scope) return `${c.id} waits for a write scope: ${scope}`;
        return `${c.id}: no free agent or quota`;
      });
    const quota = this.usage
      .all()
      .map((u) => `${u.runtime} session ${windowText(u.session)}, weekly ${windowText(u.weekly)}`);
    // The digest has no disk section: its last line (quota) carries the footprint too.
    return { decisions, actions, stuck, idle, quota: [...quota, this.diskStatus()] };
  }

  /**
   * A run ended: freeze its summary and send the notification that opens it (UI-35). Deferred, since the queue and
   * the economy call in from inside database transactions; a run that was never recorded (started before an
   * upgrade) gets the plain notification.
   */
  private runEnded(project: string, kind: "eat" | "lick_all"): void {
    const title = kind === "eat" ? `Eat finished for ${project}` : `lick all finished for ${project}`;
    const event = kind === "eat" ? "eat.finished" : "lick.finished";
    void Promise.resolve()
      .then(() => this.runs.end(project, kind))
      .then((summary) => {
        if (summary) this.notify(event, title, runSummaryLine(summary), `/p/${project}/runs/${summary.id}`);
        else
          this.notify(
            event,
            title,
            kind === "eat" ? "No more ready cards" : "Its interviews ended",
            `/p/${project}`,
          );
      })
      .catch((e: unknown) => {
        this.problem(e, `run summary of ${project}`);
        this.notify(event, title, "Its summary could not be built: see the digest", `/p/${project}`);
      });
  }

  /** What a run summary is built from: the project now, and the merges, sessions and tokens of its window. */
  private async runFacts(project: string, window: { since: string; until: string }): Promise<RunFacts> {
    const sources = await this.digestSources(project);
    const cards = this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project)
      .map((r) => JSON.parse(r.json) as Card);
    const why: Record<string, string> = {};
    for (const s of sources.stuck) why[s.card.id] ??= s.why;
    // The digest leaves out a card waiting for its automatic retry; the run summary still says why it stopped.
    for (const c of cards.filter((x) => x.status === "blocked" && !why[x.id])) {
      const recovery = this.recovery.get(project, c.id);
      if (recovery) why[c.id] = blockedWhy(recovery).replace(/\s+/g, " ").slice(0, 300);
    }
    // A card ran when a fang or a reviewer worked on it during the run.
    const ran = this.d.db.all<{ card_id: string }>(
      `SELECT DISTINCT card_id FROM sessions WHERE project = ? AND card_id IS NOT NULL AND kind IN ('fang', 'chew')
         AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`,
      project,
      window.until,
      window.since,
    );
    const t = this.d.db.get<{
      input: number;
      output: number;
      cache_read: number;
      cache_write: number;
      cost: number | null;
    }>(
      `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
         COALESCE(SUM(cache_read_input_tokens), 0) AS cache_read,
         COALESCE(SUM(cache_creation_input_tokens), 0) AS cache_write, SUM(cost_usd) AS cost
       FROM llm_calls WHERE project = ? AND at >= ? AND at <= ?`,
      project,
      window.since,
      window.until,
    );
    const tokens = t
      ? {
          input: t.input,
          output: t.output,
          cacheRead: t.cache_read,
          cacheWrite: t.cache_write,
          total: t.input + t.output + t.cache_read + t.cache_write,
          costUsd: t.cost,
        }
      : NO_TOKENS;
    return {
      cards,
      decisions: this.decisions.list(project),
      merged: this.digest.mergedBetween(project, window.since, window.until),
      ran: ran.map((c) => c.card_id),
      why,
      tokens,
      idle: sources.idle,
    };
  }

  /**
   * A fang's widening was granted (by the heart, the judge or the user's tap): the card's write scope grows, on its
   * issue and in its lease, so the scheduler counts the new paths, and `comment` (with the fang's justification) is
   * posted on the issue.
   */
  private async widenScope(project: Project, card: Card, paths: string[], comment: string): Promise<Card> {
    // The runner's copy keeps the status the card started with; the issue must keep the one it has now.
    const row = this.d.db.get<{ status: CardStatus }>(
      "SELECT status FROM cards WHERE project = ? AND id = ?",
      project.slug,
      card.id,
    );
    const updated = Card.parse({
      ...card,
      status: row?.status ?? card.status,
      writeScope: [...new Set([...card.writeScope, ...paths])],
    });
    await this.backend.updateCard(project, updated);
    this.cacheCard(project.slug, updated);
    this.d.db.run(
      "UPDATE leases SET scopes = ? WHERE project = ? AND card_id = ?",
      JSON.stringify(updated.writeScope.map((w) => parseScope(w, updated.repo))),
      project.slug,
      updated.id,
    );
    await this.backend
      .comment(project, updated, comment)
      .catch((e) =>
        this.d.log?.warn(
          `the widened write scope of ${card.id} could not be posted on its issue: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    this.hub.publish({ type: "actions.updated" }, project.slug);
    return updated;
  }

  // ---------- follow-ups ----------

  /**
   * Problems a fang found outside its card's scope become FIX-N cards, ready to run: one file each, never a
   * duplicate of an unfinished card (same problem, in this file or another), never something the card itself may fix.
   * A plain finding waits for the card that found it. A bug that blocks something (`blocks`) is a critical fix based
   * on the default branch, so it runs at once; one that blocks every card may also take a running card's slot.
   * Resolves with the ids of the cards that track the findings.
   */
  private async createFollowUps(
    project: Project,
    from: Card,
    findings: FollowUp[],
    sessionId: string,
    blocks: BugBlocks = "none",
  ): Promise<string[]> {
    const blocker = blocks !== "none";
    const tracking: string[] = [];
    const track = (card: Card) => {
      if (!tracking.includes(card.id)) tracking.push(card.id);
      if (blocks === "everything")
        this.urgent.set(`${project.slug}/${card.id}`, `${project.slug}/${from.id}`);
    };
    const ownScope = scopeMatcher(from);
    const all = await this.backend.listCards(project);
    const open = all.filter((c) => c.status !== "done" && c.status !== "cancelled");
    const created: string[] = [];
    for (const f of findings) {
      const path = f.path.replace(/^\.\//, "");
      const plain =
        !path.startsWith("/") && !path.split("/").some((s) => s === ".." || s === "" || s === ".git");
      if (!plain || /[\\*?[\]{}]/.test(path)) continue;
      if (ownScope(path)) continue; // the fang may fix it within its own card
      // The fang's own judgement first (it read the code); without one, the titles are compared.
      const judged = f.duplicateOf ? open.find((c) => c.id === f.duplicateOf) : undefined;
      const same = judged ?? open.find((c) => sameProblem({ title: f.title, path }, c));
      // A blocker parks the card that found it until the card tracking it ends: only a card that runs by itself may
      // track it. One in the backlog (maybe without scope or criteria) or blocked would leave the finder parked.
      const stalls = blocker && same !== undefined && !RUNS_BY_ITSELF.has(same.status);
      if (same && !stalls) {
        // Not a new card: the open one hears of it, with where else it shows.
        await this.backend
          .comment(project, same, `### Also found by ${from.id}\n\n${f.title} (${path}): ${f.detail}`)
          .catch(() => {});
        if (same.id === from.id) continue;
        track(blocker ? await this.makeCritical(project, same, from) : same);
        continue;
      }
      const draft: Card = {
        id: draftId(from.repo),
        title: f.title,
        project: project.slug,
        repo: from.repo,
        type: "fix",
        risk: "low",
        status: "ready",
        version: from.version,
        priorityCritical: blocker,
        skills: [],
        // A plain finding is about the code as the finding card left it: run after that card is merged. A blocker
        // is fixed on the default branch, while the card that found it waits.
        dependsOn: blocker ? [] : [from.id],
        consumes: [],
        produces: [],
        writeScope: [path],
        tokenBudget: 100_000,
        acceptance: [f.detail, `Only ${path} changes.`, "The project's checks pass."],
        references: [],
        createdAt: this.now().toISOString(),
      };
      const card = await this.backend.createCard(project, {
        ...draft,
        risk: effectiveRisk(draft, project.slug),
      });
      await this.backend.comment(project, card, `### Found by ${from.id}\n\n${f.detail}`).catch(() => {});
      if (same && stalls)
        await this.backend
          .comment(
            project,
            same,
            `### Also found by ${from.id}, as a blocker\n\n${f.title} (${path}): ${f.detail}\n\nThis card is ${same.status}, so the critical fix ${card.id} was filed for it.`,
          )
          .catch(() => {});
      open.push(card);
      created.push(`${card.id} ${card.title} (${path})`);
      track(card);
    }
    if (created.length === 0) return tracking;
    const list = created.map((c) => `- ${c}`).join("\n");
    await this.backend.comment(project, from, `### Follow-up cards\n\n${list}`).catch(() => {});
    this.sessionMessage(
      project.slug,
      sessionId,
      `Created follow-up card(s) for what you found outside your scope:\n${list}`,
    );
    this.noteForHead(
      project.slug,
      `${from.id}'s fang found problems outside its scope; created: ${created.join("; ")}.`,
    );
    this.notify(
      "card.handoff",
      `${created.length} follow-up card(s) from ${from.id}`,
      created.join("; ").slice(0, 200),
      `/p/${project.slug}/board`,
    );
    // A blocker starts when the card that found it parks and frees its slot (slotFreed), not before.
    return tracking;
  }

  /**
   * An open card that repeats a blocking bug becomes a critical fix, and stops waiting for the card that found it
   * (which now waits for it).
   */
  private async makeCritical(project: Project, card: Card, from: Card): Promise<Card> {
    if (card.priorityCritical && !card.dependsOn.includes(from.id)) return card;
    const updated: Card = {
      ...card,
      priorityCritical: true,
      dependsOn: card.dependsOn.filter((id) => id !== from.id),
    };
    try {
      await this.backend.updateCard(project, updated);
      return updated;
    } catch (e) {
      this.problem(e, `making ${card.id} critical`);
      return card;
    }
  }

  // ---------- retry ----------

  /**
   * Put a blocked card back in Ready; its next run continues on its existing branch and pull request, or, with
   * `from: "scratch"`, closes that pull request with a comment and starts a new branch.
   */
  async retryCard(projectSlug: string, cardId: string, reason: string, from: RetryFrom = "branch") {
    const project = this.projects.get(projectSlug);
    const card = await this.findCard(project, cardId);
    if (card.status !== "blocked")
      throw new Error(`${cardId} is ${card.status}, not blocked: only blocked cards can be retried`);
    if (heartKind(card) !== null)
      throw new Error(`${cardId} is run by the heart, not by a fang: it cannot be retried`);
    // The user's retry replaces any automatic one, and its cause counts from zero again (ADR 0040).
    this.recovery.drop(project.slug, card.id);
    const retry = await this.runner.prepareRetry(project, card, reason, from);
    await this.setCardStatus(project, card, "ready");
    return retry;
  }

  // ---------- edits by the user ----------

  /** The user edits a card nobody is working on: a backlog or Ready one. */
  async editCard(projectSlug: string, cardId: string, changes: EditCardRequest): Promise<void> {
    const project = this.projects.get(projectSlug);
    const key = `${project.slug}/${cardId}`;
    if (this.editing.has(key)) throw new Error(`another edit of ${cardId} is being saved: try again`);
    this.editing.add(key);
    try {
      const card = (await this.cards(project)).find((c) => c.id === cardId);
      if (!card) throw new Error(`${project.slug} has no card ${cardId}`);
      if (card.status !== "backlog" && card.status !== "ready")
        throw new Error(`${cardId} is ${card.status}: only backlog and Ready cards can be edited`);
      // Checked after the read: a card launched just before this edit may still read as Ready.
      if (this.running.has(key)) throw new Error(`${cardId} is running: it can no longer be edited`);
      const fields = Object.entries(changes)
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field);
      const allowed: readonly string[] = EDITABLE[card.status];
      const refused = fields.filter((f) => !allowed.includes(f));
      if (refused.length > 0)
        throw new Error(
          `${refused.join(", ")} cannot be edited on a ${card.status} card (editable: ${allowed.join(", ")})`,
        );
      const { lane, ...rest } = changes;
      const updated = Card.parse({ ...card, ...rest, ...(lane ? { backlog: lane } : {}) });
      await this.backend.updateCard(project, updated);
      this.cacheCard(project.slug, updated);
      const changed = fields.join(", ");
      // The edit is saved: a failed comment is reported, not turned into a failed edit.
      await this.backend
        .comment(project, updated, `edited by the user: ${changed}`)
        .catch((e) => this.problem(e, `commenting on ${cardId}'s edit`));
      this.noteForHead(project.slug, `The user edited ${cardId}: ${changed}.`);
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId, status: updated.status },
        project.slug,
      );
    } finally {
      this.editing.delete(key);
    }
  }

  // ---------- rescue (ADR 0014) ----------

  async startRescue(projectSlug: string, goal: string) {
    const r = await this.rescue.start(this.projects.get(projectSlug), goal).catch((e: unknown) => {
      this.d.log?.warn(
        `rescue in ${projectSlug} failed to start: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw e;
    });
    this.notify(
      "head.question",
      `${r.card.id} started`,
      goal.slice(0, 200),
      `/p/${projectSlug}/fang/${r.sessionId}`,
    );
    return r;
  }

  async shipRescue(projectSlug: string) {
    return this.rescue.ship(this.projects.get(projectSlug));
  }

  async abortRescue(projectSlug: string) {
    await this.rescue.abort(this.projects.get(projectSlug));
  }

  /**
   * After a self-update: report how it went once this boot is healthy, and run the doctor. A rollback by the
   * deploy guard is reported at once.
   */
  afterBoot(doctor: () => Promise<{ ok: boolean; output: string }>): void {
    const record = deployRecord(this.d.paths.home);
    if (!record) return;
    const rolled = record as typeof record & { rolledBack?: boolean };
    if (rolled.rolledBack) {
      this.d.db.kvSet("update.blocked", record.to);
      clearDeploy(this.d.paths.home);
      this.notify(
        "heart.problem",
        "boros rolled back an update",
        `${record.to.slice(0, 7)} did not stay up; boros is back on ${record.from.slice(0, 7)}. Start a rescue to fix it.`,
      );
      return;
    }
    const timer = setTimeout(() => {
      clearDeploy(this.d.paths.home);
      void doctor().then((r) => {
        if (r.ok)
          this.notify(
            "card.finished",
            "boros updated itself",
            `Now on ${record.to.slice(0, 7)}; boros doctor passed.`,
          );
        else this.notify("heart.problem", "boros updated, but boros doctor failed", r.output.slice(-300));
      });
    }, HEALTHY_AFTER_MS);
    timer.unref?.();
  }

  /** A warning when a card action names cards the project does not have (a head may believe stale facts). */
  private unknownCards(projectSlug: string | null, action: HeadAction, justCreated: string[] = []): string {
    if (!projectSlug) return "";
    const text = JSON.stringify(action);
    // The ids a create_cards is about to make are not cards yet; the others are those of its target project.
    const creating = action.action === "create_cards" ? action.cards.map((c) => c.id) : [];
    const target = action.action === "create_cards" ? (action.project ?? projectSlug) : projectSlug;
    const named = new Set(cardMentions(text));
    const cards = this.cachedCards(target);
    const known = new Set([...creating, ...justCreated]);
    // A card is known by its id or by its old id (ADR 0035).
    const unknown = [...named].filter((id) => !known.has(id) && !resolveCardRef(cards, id).ok);
    return unknown.length === 0
      ? ""
      : `\n⚠ Not cards of this project: ${unknown.join(", ")}. The head may be wrong.`;
  }

  /** A card as the head asked for it: complete and ready, or a backlog reminder with defaults to fill later. */
  private newCard(project: string, c: BacklogNewCard | ReadyNewCard): Card {
    const createdAt = this.now().toISOString();
    if ("backlog" in c)
      return {
        ...c,
        project,
        status: "backlog",
        createdAt,
        risk: "low",
        version: "v1",
        priorityCritical: false,
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [],
        acceptance: [],
        references: [],
        tokenBudget: this.d.settings.get().cards.defaultTokenBudget,
      };
    return { ...c, project, status: "ready", createdAt };
  }

  /** Card actions come from a project's own chat and touch only that project. */
  private ownProject(projectSlug: string | null): Project {
    if (!projectSlug) throw new Error("card actions belong to a project's chat");
    return this.projects.get(projectSlug);
  }

  /**
   * A card may only depend on a card that can still be done: one that exists (or is created in the same action) and
   * is not cancelled. Otherwise it would wait forever.
   */
  private refuseDeadDependencies(
    existing: Card[],
    created: Map<string, CardStatus>,
    cards: Array<{ id: string; dependsOn: string[] }>,
  ): void {
    const status = new Map<string, CardStatus>([
      ...existing.map((c) => [c.id, c.status] as const),
      ...created,
    ]);
    const dead = cards.flatMap((c) =>
      c.dependsOn
        .filter((d) => d === c.id || !status.has(d) || status.get(d) === "cancelled")
        .map((d) => `${c.id} depends on ${d} (${d === c.id ? "itself" : (status.get(d) ?? "no such card")})`),
    );
    if (dead.length > 0)
      throw new Error(`${dead.join("; ")}. Depend only on cards that exist and are not cancelled.`);
  }

  /** A card may only consume a contract that a card produces, like a dependency must exist (FIX-13). */
  private refuseUnknownContracts(
    existing: Card[],
    cards: Array<{ id: string; consumes: string[]; produces: string[] }>,
  ): void {
    const reason = unknownContracts(existing, cards);
    if (reason) throw new Error(reason);
  }

  /**
   * A card by id, read from the backend. GitHub's issue list has once left out a card that existed: before saying a
   * card is missing, read the list once more.
   */
  private async findCard(project: Project, id: string): Promise<Card> {
    // `#12`, `repo#12` or an old id (ADR 0035); a reference that is not one, or is ambiguous, needs no second read.
    const first = resolveCardRef(await this.cards(project), id);
    if (first.ok) return first.card;
    if (!/^no card /.test(first.reason)) throw new Error(`${project.slug}: ${first.reason}`);
    const again = resolveCardRef(await this.cards(project), id);
    if (!again.ok) throw new Error(`${project.slug} has no card ${id}`);
    this.d.log?.warn(`${project.slug}: the card list left out ${id}; it was there on a second read`);
    return again.card;
  }

  /**
   * The id of the card a reference names (`#12`, `repo#12`, an old `AREA-N`), for the CLI and other callers that
   * pass on what a person typed. Throws the reason when it names no card or is ambiguous.
   */
  async resolveCard(projectSlug: string, ref: string): Promise<string> {
    return (await this.findCard(this.projects.get(projectSlug), ref)).id;
  }

  /**
   * The action with the cards it names as their ids (ADR 0035): the card it acts on and its dependencies, each
   * written `#12`, `repo#12` or as an old id. Throws the reason for a reference that names no card or is ambiguous.
   */
  private async canonicalCards(projectSlug: string | null, action: HeadAction): Promise<HeadAction> {
    if (
      !projectSlug ||
      action.action === "create_cards" ||
      action.action === "run_command" ||
      !("card" in action)
    )
      return action;
    const project = this.projects.get(projectSlug);
    const card = (await this.findCard(project, action.card)).id;
    if (action.action === "update_card" && action.changes.dependsOn) {
      const dependsOn = this.resolveDependencies(await this.cards(project), action.changes.dependsOn);
      return { ...action, card, changes: { ...action.changes, dependsOn } };
    }
    if (action.action === "promote_card" && action.fields.dependsOn) {
      const dependsOn = this.resolveDependencies(await this.cards(project), action.fields.dependsOn);
      return { ...action, card, fields: { ...action.fields, dependsOn } };
    }
    return { ...action, card };
  }

  /** The dependencies as card ids: each `#12`, `repo#12` or old id resolved, or refused with the reason. */
  private resolveDependencies(cards: Card[], deps: string[], known = new Map<string, string>()): string[] {
    return deps.map((d) => {
      const mapped = known.get(d);
      if (mapped) return mapped;
      const r = resolveCardRef(cards, d);
      if (!r.ok) throw new Error(`dependency ${d}: ${r.reason}`);
      return r.card.id;
    });
  }

  private async unfinishedCard(project: Project, id: string): Promise<Card> {
    const card = await this.findCard(project, id);
    if (card.status === "done" || card.status === "cancelled")
      throw new Error(`${id} is already ${card.status}`);
    return card;
  }

  /** The chat project-wide events go to: the live Boros Head, or after a restart the stored current one. */
  private borosHeadId(projectSlug: string | null): string | undefined {
    return (
      this.heads.get(projectSlug ?? "") ??
      (projectSlug ? this.sessions.chats.currentBoros(projectSlug)?.sessionId : undefined)
    );
  }

  private systemMessage(projectSlug: string | null, text: string, sessionId?: string): void {
    const headId = sessionId ?? this.borosHeadId(projectSlug);
    this.hub.publish(
      {
        type: "chat.message",
        message: {
          id: `sys-${Date.now()}-${Math.random()}`,
          sessionId: headId ?? "",
          role: "system",
          text,
          at: this.now().toISOString(),
        },
      },
      projectSlug,
    );
  }

  /** A message from the heart kept in a session's chat history. */
  private sessionMessage(
    projectSlug: string | null,
    sessionId: string,
    text: string,
    role: "system" | "user" = "system",
  ): void {
    const message = {
      id: randomUUID(),
      sessionId,
      role,
      text: this.d.settings.get().transcripts.maskSecrets ? maskSecrets(text) : text,
      at: this.now().toISOString(),
    };
    this.d.db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
      message.id,
      message.sessionId,
      message.role,
      message.text,
      message.at,
    );
    this.hub.publish({ type: "chat.message", message }, projectSlug);
  }

  // ---------- commands ----------

  async command(projectSlug: string | null, command: HeartCommand, arg?: string): Promise<string> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    const project = projectSlug ? this.projects.get(projectSlug) : null;
    switch (command) {
      case "bite": {
        if (!project) throw new Error("bite needs a project");
        const cards = await this.cards(project);
        // `#12`, `repo#12` or an old id (ADR 0035); `#WEB-3` as typed before it.
        const named = arg ? resolveCardRef(cards, /^#[A-Z]/.test(arg) ? arg.slice(1) : arg) : null;
        if (named && !named.ok) return `${arg} is not a card of ${project.slug}: ${named.reason}.`;
        const target = named?.ok ? named.card : this.pick(cards, () => true);
        if (!target)
          return "No card is ready: they are all blocked, waiting on decisions or the board is empty.";
        if (target.status !== "ready") return `${target.id} is ${target.status}, not ready.`;
        const unproduced = unproducedContracts(cards).get(target.id);
        if (unproduced) return `${target.id} cannot start: ${unproducedReason(unproduced)}.`;
        // A card named by id waits for the same things as one the scheduler picks.
        const waits = blockers(target, new Map(cards.map((c) => [c.id, c])), frozenContracts(cards));
        if (waits.length > 0) return `${target.id} cannot start yet: it waits for ${waits.join(", ")}.`;
        if (this.editing.has(`${project.slug}/${target.id}`))
          return `${target.id} is being edited: try again in a moment.`;
        // Files reserved for a card that waited longer are not taken by a bite either (FIX-99).
        const eligible = this.economy.eligible(project.slug);
        const reserved = arg
          ? this.reservedReason(cards, target.id, (c) => c.id === target.id || eligible(c))
          : null;
        if (reserved)
          return `${target.id} cannot start yet: ${reserved}. Bite it again once they are free, or eat ${project.slug} to start it then.`;
        if (this.updater.holding())
          return `${target.id} waits: ${this.updateStatus()} Bite it again after the restart.`;
        // Offline, nothing new starts (FIX-77).
        const offline = this.connectivity.statusLine();
        if (offline) return `${target.id} waits: ${offline} Bite it again once boros is back online.`;
        this.launch(project, target);
        return `Next: ${target.id} ${target.title} (${target.type}, ${target.version}).`;
      }
      case "eat": {
        if (!project) throw new Error("eat needs a project");
        // Check the queue first (pure, no tokens). A problem skips only the cards it names: every other card runs
        // (principle 1), so eat never refuses the whole project.
        const check = describePreflight(preflight(await this.cards(project)));
        this.economy.setEat(project.slug, "eating", arg ?? null);
        this.runs.start(project.slug, "eat");
        this.notify("eat.started", `Eating ${project.slug}`, "Executing ready cards", `/feast`);
        const reply = await this.eatReply(project, await this.tick());
        return [
          reply,
          ...(check.problems.length > 0
            ? ["Skipped until fixed (every other card runs):", ...check.problems.map((p) => `- ${p}`)]
            : []),
          ...(check.warnings.length > 0 ? ["Warning:", ...check.warnings.map((w) => `- ${w}`)] : []),
        ].join("\n");
      }
      case "bask":
        if (!project) throw new Error("bask needs a project");
        this.economy.setEat(project.slug, "paused", "bask");
        return "Paused: running cards finish, no new card starts.";
      case "rattle":
        return project ? this.rattle(project) : this.rattleAll();
      case "resume":
        if (!project) throw new Error("resume needs a project");
        return this.resumeQuota(project.slug);
      case "lick": {
        if (!project) throw new Error("lick all needs a project");
        const words = (arg ?? "all").trim().toLowerCase().split(/\s+/);
        if (words[0] === "stop" && words.length === 1) return this.interviews.stop(project.slug);
        if (words[0] === "all" && words.length <= 2) {
          const lane = words[1] ?? "near-term";
          if (lane === "near-term" || lane === "long-term") return this.interviews.start(project.slug, lane);
        }
        return "lick takes `all`, `all long-term` or `stop`. To interview one card, write `lick <ID>` in a chat.";
      }
      case "shed":
      case "evolve":
      case "strike":
      case "milk":
      case "hatch":
      case "coil": {
        const head = this.head(projectSlug);
        void this.chat(head.id, `Run the \`${command}\` skill${arg ? ` with: ${arg}` : ""}.`);
        return `Started ${command} in the boros chat.`;
      }
    }
  }

  /** What eat did: the cards now running, or why none could start. */
  private async eatReply(project: Project, feast: FeastState): Promise<string> {
    const running = feast.projects.find((p) => p.project === project.slug)?.running ?? [];
    if (running.length > 0)
      return `Eating ${project.slug}: running ${running.join(", ")}. Each one has its tab under Fangs.`;
    const ready = (await this.cards(project)).filter((c) => c.status === "ready" && heartKind(c) === null);
    const why = this.updater.holding()
      ? this.updateStatus()
      : feast.limitedBy
        ? `the machine or the provider is limiting agents (${feast.limitedBy}). They start as soon as it eases.`
        : ready.length === 0
          ? "no card is ready."
          : `${ready.length} card(s) are ready, but none can start now: they wait on dependencies or contracts, or for files running cards write (rattle says why for each).`;
    return `Eating ${project.slug}, but nothing started: ${why}`;
  }

  private async rattle(project: Project): Promise<string> {
    const cards = await this.cards(project);
    const by = (s: CardStatus) => cards.filter((c) => c.status === s);
    const unproduced = unproducedContracts(cards);
    const lines = [
      `${project.name}: ${by("ready").length} ready · ${by("in_progress").length + by("review").length + by("merging").length} running · ${by("needs_decision").length} need you · ${by("blocked").length} blocked · ${by("done").length} done`,
      ...by("needs_decision").map((c) => `- needs you: ${c.id} ${c.title}`),
      ...by("blocked").map((c) => `- blocked: ${c.id} ${c.title}`),
      ...by("awaiting_approval").map((c) => `- awaiting approval: ${c.id} ${c.title}`),
      // Every card produces, whatever its status: only the Ready cards that are skipped are listed.
      ...by("ready").flatMap((c) => {
        const missing = unproduced.get(c.id);
        if (missing) return [`- skipped: ${c.id}: ${unproducedReason(missing)}`];
        const scope = this.scopeWaits.reason(project.slug, c.id);
        return scope ? [`- waits: ${c.id}: ${scope}`] : [];
      }),
      ...this.migrationLines(project.slug),
    ];
    const machine = this.machineStatus();
    return [...lines, ...(machine ? [`- ${machine}`] : []), `- ${this.diskStatus()}`].join("\n");
  }

  private async rattleAll(): Promise<string> {
    const lines = await Promise.all(
      this.projects.list().map(async (p) => {
        const [summary] = (await this.rattle(p)).split("\n");
        const [migration] = this.migrationLines(p.slug);
        return migration ? `${summary}\n${migration}` : summary;
      }),
    );
    const machine = this.machineStatus();
    if (lines.length === 0) return "No projects yet. Say what you want to build, or use hatch / coil.";
    return [...lines, ...(machine ? [machine] : []), this.diskStatus()].join("\n");
  }

  /**
   * What the scheduler plans a project's cards from: the running cards' leases (every project's: repositories may be
   * shared), the overlap rules with the project's shared-file limit, and how long each card waited (FIX-87).
   */
  private schedulingInput(cards: Card[]): SchedulingInput {
    const slug = cards[0]?.project ?? "";
    const byKey = new Map(cards.map((c) => [`${c.project}/${c.id}`, c]));
    const leased = this.d.db
      .all<{ project: string; card_id: string; scopes: string }>(
        "SELECT project, card_id, scopes FROM leases",
      )
      .map((r) => {
        let scopes: Scope[];
        try {
          scopes = JSON.parse(r.scopes) as Scope[];
        } catch {
          // An unreadable lease is taken to cover its whole repository: a false overlap only costs parallelism.
          scopes = [{ repo: byKey.get(`${r.project}/${r.card_id}`)?.repo ?? "", glob: "**" }];
        }
        return holder(r.card_id, scopes, byKey.get(`${r.project}/${r.card_id}`));
      });
    const s = this.d.settings.get().scheduler;
    const globs = exclusiveGlobs(s);
    const exclusiveFiles = new Map<string, string[]>();
    for (const repo of this.projects.list().find((p) => p.slug === slug)?.repos ?? []) {
      const files = this.repoFiles.files(repo.path);
      if (files) exclusiveFiles.set(repo.name, exclusiveFilesIn(files, globs));
    }
    const rules = concurrencyRules(
      s,
      this.conflictFeedback.limit(slug, s.sharedFileConcurrency),
      exclusiveFiles,
    );
    return {
      cards,
      frozenContracts: frozenContracts(cards),
      leased,
      rules,
      waited: this.scopeWaits.waited(slug),
    };
  }

  /** A card merged: record whether it needed conflict rework, and move the shared-file limit when due (FIX-87). */
  private mergeOutcome(project: string, card: string): void {
    // The merge may have added a migration.
    this.repoFiles.invalidate();
    const conflict = (this.recovery.get(project, card)?.attempts.conflict ?? 0) > 0;
    const s = this.d.settings.get().scheduler;
    const change = this.conflictFeedback.recordMerge(
      project,
      card,
      conflict,
      s.sharedFileConcurrency,
      s.maxConflictShare,
    );
    if (!change) return;
    this.digest.recordNote(project, {
      ref: `shared-file-limit:${card}`,
      title: `Shared-file limit ${change.to < change.from ? "lowered" : "raised"} to ${change.to}`,
      detail: change.detail,
    });
    this.hub.publish({ type: "digest.updated", project }, project);
  }

  /**
   * The next card to start: of the cards passing `filter`, in the scheduler's order, the first that `want` accepts and
   * that can start now. Every card passing `filter` competes, so a path that starts one given card (`want`) still
   * respects the files reserved for the aged cards ahead of it (FIX-99).
   */
  private pick(cards: Card[], filter: (c: Card) => boolean, want: Want = () => true): Card | undefined {
    return pickBatch(this.schedulingInput(cards), 1, this.startable(cards, filter), want)[0];
  }

  /** The cards the heart may start, among those passing `filter`. */
  private startable(cards: Card[], filter: (c: Card) => boolean): (c: Card) => boolean {
    const unproduced = unproducedContracts(cards);
    return (c) =>
      heartKind(c) === null &&
      !unproduced.has(c.id) &&
      !this.editing.has(`${c.project}/${c.id}`) &&
      filter(c);
  }

  /** Why a card cannot take its files now because they are reserved for an aged card ahead of it, or null (FIX-99). */
  private reservedReason(cards: Card[], id: string, filter: (c: Card) => boolean): string | null {
    const plan = planBatch(this.schedulingInput(cards), 1, this.startable(cards, filter), (c) => c.id === id);
    return plan.reserved.has(id) ? (plan.waiting.get(id) ?? null) : null;
  }

  /** Cards running work a restart would interrupt: every running card except those awaiting approval. */
  private busyCards(): string[] {
    return [...this.running.keys()].filter((key) => {
      const slash = key.indexOf("/");
      return !this.runner.awaitingApproval(key.slice(0, slash), key.slice(slash + 1));
    });
  }

  /**
   * After a restart, a card that was awaiting approval waits for it again, its pull request as it is; approving it
   * merges it.
   */
  private resumeApproval(project: Project, card: Card): void {
    const key = `${project.slug}/${card.id}`;
    if (this.running.has(key)) return;
    const p = this.runner
      .resumeApproval(project, card)
      .catch((e) => this.problem(e, `${card.id}`))
      .finally(() => {
        this.running.delete(key);
        void this.tick().catch(() => {});
      });
    this.running.set(key, p);
  }

  private launch(project: Project, picked: Card, express = false): void {
    const key = `${project.slug}/${picked.id}`;
    if (this.running.has(key) || this.editing.has(key)) return;
    if (express) this.express = key;
    this.urgent.delete(key);
    this.preempting.delete(key);
    this.scopeWaits.forget(project.slug, picked.id);
    const card = this.withLatestEdits(project.slug, picked);
    // Lease the write scope synchronously so the same tick cannot pick an overlapping card.
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      this.now().toISOString(),
    );
    const p = this.runner
      .run(project, card)
      .catch((e) => this.problem(e, `${card.id}`))
      .finally(() => {
        this.running.delete(key);
        if (this.express === key) this.express = null;
        // A card finished: its slot is free for the next one.
        this.tickSoon();
      });
    this.running.set(key, p);
  }

  /** The list a card was picked from may be older than an edit saved since: the cache has the edited fields. */
  private withLatestEdits(project: string, card: Card): Card {
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project,
      card.id,
    );
    if (!row) return card;
    const { title, description, tokenBudget, priorityCritical } = JSON.parse(row.json) as Card;
    return { ...card, title, description, tokenBudget, priorityCritical };
  }

  private async mergeLock<T>(fn: () => Promise<T>): Promise<T> {
    this.merging++;
    const next = this.mergeChain.then(fn, fn).finally(() => {
      this.merging--;
    });
    this.mergeChain = next.catch(() => {});
    return next;
  }

  /**
   * A self-update past its drain deadline: keep every running card's work on its branch so it continues there after
   * the restart. Holds the merge lock, so no merge starts while the restart is near.
   */
  private async checkpointRunning(): Promise<void> {
    await this.mergeLock(async () => {
      for (const { project: slug, card } of this.runner.activeCards()) {
        if (this.runner.awaitingApproval(slug, card.id)) continue;
        const project = this.projects.list().find((p) => p.slug === slug);
        if (!project) continue;
        await this.runner
          .checkpoint(project, card)
          .catch((e: unknown) => this.problem(e, `checkpoint of ${slug}/${card.id}`));
      }
    });
  }

  // ---------- quota pauses (principle 5: resume by itself as soon as it can) ----------

  /**
   * The sessions the research runs on. A refusal for quota is waited out here, like a card's or an interview's pause,
   * so the decision service only ever sees turns the runtime accepted.
   */
  private researchSessions(): Pick<SessionManager, "start" | "send" | "end"> {
    return {
      start: (spec) => {
        const info = this.sessions.start(spec);
        this.researches.set(info.id, {
          project: info.project ?? "",
          cardId: spec.cardId ?? null,
          cancelled: false,
          abandoned: false,
          pause: null,
        });
        return info;
      },
      send: (sessionId, text, from) => this.researchTurn(sessionId, text, from),
      end: (sessionId) => {
        const abandoned = this.researches.get(sessionId)?.abandoned;
        this.researches.delete(sessionId);
        this.sessions.end(sessionId);
        // The service ends its session before it records: throwing here keeps a cancelled card free of a decision
        // that nothing was researched for.
        if (abandoned) throw new Error("its card was cancelled while the research waited for quota");
      },
    };
  }

  /**
   * One turn of a research session. While the runtime refuses it for quota, wait for the window to reset or the next
   * try (`feast.quotaRetryMinutes`), whichever comes first, then send the same message again; a reset seen in a
   * provider reading or the user's resume wakes it sooner, and cancelling its card ends it.
   */
  private async researchTurn(
    sessionId: string,
    text: string,
    from: Parameters<SessionManager["send"]>[2],
  ): ReturnType<SessionManager["send"]> {
    const run = this.researches.get(sessionId);
    const unanswered = { text: "", isError: true, costUsd: 0, tokens: 0 };
    if (run?.abandoned) return unanswered;
    let paused: { window: QuotaWindow; since: Date } | null = null;
    for (;;) {
      const turn = await this.sessions.send(sessionId, text, from);
      if (!run) return turn;
      const runtime = this.sessions.get(sessionId)?.runtime ?? null;
      if (!turn.quota) {
        if (paused && !turn.isError) {
          this.tellResearch(run, "Resumed: the runtime accepts work again.");
          if (runtime) this.quotaRestored(runtime, paused.window, paused.since);
        }
        return turn;
      }
      if (!run.cancelled) {
        const first = paused === null;
        paused ??= { window: turn.quota.window, since: this.now() };
        await this.waitForResearchQuota(run, runtime, turn.quota, first);
      }
      if (run.cancelled) {
        run.abandoned = true;
        return { ...unanswered, tokens: turn.tokens };
      }
    }
  }

  /** Only the first pause of a refusal is told to the user. */
  private async waitForResearchQuota(
    run: ResearchRun,
    runtime: RuntimeId | null,
    quota: { window: QuotaWindow; resetsAt: string | null },
    first: boolean,
  ): Promise<void> {
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = quota.resetsAt ? Date.parse(quota.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    if (first) {
      const at = new Date(now + untilReset).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      const what = run.cardId ?? "An interview's research";
      const why = `The runtime's ${quota.window} quota is used up.`;
      const then = `continues by itself at ${at}; boros tries again every ${minutes} minutes in case it resets early.`;
      this.notify(
        "card.handoff",
        `${what} paused until ${at}`,
        `${why} The research ${then}`,
        run.cardId ? `/p/${run.project}/board` : `/p/${run.project}`,
      );
      this.tellResearch(run, `Paused: the runtime's ${quota.window} quota is used up. The research ${then}`);
    }
    await new Promise<void>((resolve) => {
      // Unreferenced: a waiting research never keeps a stopping heart alive.
      const timer = setTimeout(resolve, Math.min(untilReset, minutes * 60_000));
      timer.unref();
      run.pause = {
        runtime,
        window: quota.window,
        wake: () => {
          clearTimeout(timer);
          resolve();
        },
      };
    });
    run.pause = null;
  }

  /** A card's research is told in its fang's chat. */
  private tellResearch(run: ResearchRun, text: string): void {
    const fang = run.cardId ? this.runner.fangOf(run.project, run.cardId) : null;
    if (fang) this.sessionMessage(run.project, fang, text);
  }

  /** End matching research pauses now; returns their cards (or "interview"). */
  private wakeResearch(match: PauseMatch): string[] {
    const woken: string[] = [];
    for (const { project, cardId, pause } of this.researches.values()) {
      if (!pause) continue;
      const hit =
        "project" in match
          ? project === match.project
          : pause.runtime === match.runtime && pause.window === match.window;
      if (!hit) continue;
      pause.wake();
      woken.push(cardId ?? "interview");
    }
    return woken;
  }

  private cancelResearch(project: string, cardId: string): void {
    for (const run of this.researches.values()) {
      if (run.project !== project || run.cardId !== cardId) continue;
      run.cancelled = true;
      run.pause?.wake();
    }
  }

  /** A provider reading showed that a window of `runtime` reset: its paused cards and paused eats resume. */
  private quotaReset(runtime: RuntimeId, window: QuotaWindow): void {
    this.runner.wakeQuota({ runtime, window });
    this.wakeResearch({ runtime, window });
    this.wakeInterviews({ runtime, window });
    const why = `The ${window === "weekly" ? "weekly" : "session"} window of ${runtime} reset`;
    const projects = this.projects.list().map((p) => p.slug);
    if (this.economy.resumeAll(projects, runtime, window, why).length > 0) this.tickSoon();
  }

  /**
   * A card paused for quota had a turn accepted again: the provider has room on that window, whatever the last
   * reading said. Everything else waiting on it resumes, and a reading older than the pause stops counting.
   */
  private quotaRestored(runtime: RuntimeId, window: QuotaWindow, since: Date): void {
    this.usage.restored(runtime, window, since);
    this.runner.wakeQuota({ runtime, window });
    this.wakeResearch({ runtime, window });
    this.wakeInterviews({ runtime, window });
    const why = `${runtime} accepts work again`;
    const projects = this.projects.list().map((p) => p.slug);
    if (this.economy.resumeAll(projects, runtime, window, why).length > 0) this.tickSoon();
  }

  /**
   * A runtime's plan or limits changed (the user changed the plan in Settings, or its readings contradicted the
   * stored ones): its readings were cleared, and every project's digest notes it once.
   */
  private limitsChanged(runtime: RuntimeId, why: string): void {
    const at = this.now().toISOString();
    for (const p of this.projects.list())
      this.digest.recordNote(p.slug, {
        ref: `quota-limits:${runtime}:${at}`,
        title: `${runtime}: plan or limits changed`,
        detail: `boros saw that ${why} (${at}). Its quota readings were cleared; the next reading tells.`,
      });
  }

  /** End matching interview pauses now; returns their cards. */
  private wakeInterviews(match: PauseMatch): string[] {
    const cards = this.interviews.wake(match);
    // After the current work: this is also called while a session's events are being read.
    if (cards.length > 0) void Promise.resolve().then(() => this.continuePausedInterviews());
    return cards;
  }

  /**
   * `boros resume <project>`: the user says the quota is back. Every quota pause of the project ends at once: its
   * paused cards resend their message in the same session and branch, its paused interviews continue, and an eat paused for quota resumes. The last
   * readings' percentages stop counting, so the eat is not paused again by them; the next reading tells.
   */
  async resumeQuota(projectSlug: string): Promise<string> {
    const project = this.projects.get(projectSlug);
    this.d.db.kvSet("activity.last", this.now().toISOString());
    const cards = [
      ...this.runner.wakeQuota({ project: project.slug }),
      ...this.wakeResearch({ project: project.slug }),
    ];
    const interviews = this.wakeInterviews({ project: project.slug });
    const eat = this.economy.eatState(project.slug);
    const quotaEat = eat.state === "paused" && eat.reason === "usage";
    if (cards.length === 0 && interviews.length === 0 && !quotaEat)
      return `Nothing of ${project.slug} is paused for quota.`;
    for (const runtime of new Set([this.economy.runtime(), ...this.usage.all().map((u) => u.runtime)])) {
      this.usage.forget(runtime, "session");
      this.usage.forget(runtime, "weekly");
    }
    if (quotaEat) this.economy.resume(project.slug, "You resumed it");
    await this.tick();
    return [
      cards.length > 0 ? `Resumed ${cards.join(", ")}: each continues in its own session.` : null,
      interviews.length > 0 ? `Resumed the interview(s) of ${interviews.join(", ")}.` : null,
      quotaEat ? `The eat of ${project.slug} resumed.` : null,
      "If the quota is still used up, they pause again by themselves.",
    ]
      .filter((l): l is string => l !== null)
      .join(" ");
  }

  // ---------- the loop: the economy decides, the heart starts agents ----------

  todayWeAreFeasting(): boolean {
    return this.economy.todayWeAreFeasting();
  }

  setTodayWeAreFeasting(on: boolean): void {
    this.economy.setTodayWeAreFeasting(on);
  }

  private signals(): LoadSignals {
    if (this.d.signals) return this.d.signals();
    return {
      cpu: Math.min(1, (loadavg()[0] ?? 0) / Math.max(1, cpus().length)),
      memory: memoryInUse(),
      rateLimitedRecently: this.usage.rateLimitedRecently(),
      mergeQueue: 0,
      freeDiskGb: freeDiskGb([this.d.paths.worktrees, tmpdir(), ...this.agentTempDirs]),
    };
  }

  /**
   * Quota windows whose last reading expired with no new one: their use is unknown since then, and boros plans on
   * them with its conservative defaults. One line per runtime, for the status and the head's status file.
   */
  private staleQuota(): string[] {
    return this.usage
      .all()
      .filter((u) => u.session.unknownSince || u.weekly.unknownSince)
      .map(
        (u) =>
          `Quota: ${u.runtime} session ${windowText(u.session)}, weekly ${windowText(u.weekly)} (no reading since; boros plans on it conservatively).`,
      );
  }

  /** boros's disk footprint by category (as of the janitor's last sweep) and the machine's free space. */
  private diskStatus(): string {
    return footprintLine(
      this.janitor.footprint(),
      this.d.settings.get().disk.budgetGb,
      this.signals().freeDiskGb ?? null,
    );
  }

  /** What the machine or a pending self-update stops, for the status and the head's status file; null when nothing. */
  private machineStatus(): string | null {
    const offline = this.connectivity.statusLine();
    const lines = [
      ...(offline ? [offline] : []),
      ...this.staleQuota(),
      ...(this.diskLow
        ? [`Machine: no new card starts while the ${this.diskLow}; running cards continue.`]
        : []),
      ...(this.updateStatus() ? [this.updateStatus()] : []),
    ];
    return lines.length > 0 ? lines.join("\n") : null;
  }

  /** A pending self-update and its drain, or "" when none is due. */
  private updateStatus(): string {
    if (!this.updater.holding()) return "";
    const running = this.busyCards().length;
    const drain = this.updater.drain();
    if (running === 0 || !drain)
      return "Update: boros is updating itself; new cards and interviews start after it.";
    const left = Math.max(0, Math.ceil((drain.deadline - this.now().getTime()) / 60_000));
    return `Update pending: no new card or interview starts; draining ${running} running card(s). In ${left} min any still running are checkpointed and continue after the restart.`;
  }

  /** Running cards that hold an agent slot: neither parked (their slot is free) nor in the express slot. */
  private activeCount(): number {
    const parked = new Set(this.runner.parkedCards().map((p) => `${p.project}/${p.card}`));
    return [...this.running.keys()].filter((k) => !parked.has(k) && k !== this.express).length;
  }

  /** Whether a critical fix runs in the express slot now (a parked one leaves it free). */
  private expressBusy(): boolean {
    const key = this.express;
    if (!key || !this.running.has(key)) return false;
    return !this.runner.parkedCards().some((p) => `${p.project}/${p.card}` === key);
  }

  /** Wake parked cards whose awaited cards have ended: each takes its slot back. */
  private async resumeParked(projects: Project[], cardsBy: Map<string, Card[]>): Promise<void> {
    const slugs = new Set(this.runner.parkedCards().map((p) => p.project));
    for (const slug of slugs) {
      const project = projects.find((p) => p.slug === slug);
      if (!project) continue;
      const cards = cardsBy.get(slug) ?? (await this.cards(project).catch(() => null));
      if (cards) this.runner.resumeParked(slug, cards);
    }
  }

  /**
   * Fixes for a bug that blocks every card start before anything else, in the free slots; returns the slots left.
   * Those that are no longer ready leave the list.
   */
  private startUrgent(projects: Project[], cardsBy: Map<string, Card[]>, slots: number): number {
    let left = slots;
    for (const key of [...this.urgent.keys()]) {
      const [slug, id] = key.split("/") as [string, string];
      const project = projects.find((p) => p.slug === slug);
      const cards = cardsBy.get(slug);
      if (!project) {
        this.urgent.delete(key);
        continue;
      }
      // A project that is not eating keeps its urgent fixes until it eats again.
      if (!cards) continue;
      if (cards.find((c) => c.id === id)?.status !== "ready" || this.running.has(key)) {
        this.urgent.delete(key);
        this.preempting.delete(key);
        continue;
      }
      if (left <= 0) continue;
      const eligible = this.economy.eligible(slug);
      const picked = this.pick(cards, eligible, (c) => c.id === id);
      if (!picked) continue;
      this.launch(project, picked);
      this.markStarted(cardsBy, slug, id);
      left--;
    }
    return left;
  }

  /** With every slot taken, one critical fix starts at once in the express slot. */
  private startExpress(projects: Project[], cardsBy: Map<string, Card[]>): void {
    if (this.diskLow || this.expressBusy()) return;
    for (const project of projects) {
      const cards = cardsBy.get(project.slug);
      if (!cards) continue;
      const eligible = this.economy.eligible(project.slug);
      const card = this.pick(cards, eligible, isCriticalFix);
      if (!card) continue;
      this.launch(project, card, true);
      this.markStarted(cardsBy, project.slug, card.id);
      return;
    }
  }

  /**
   * An urgent fix that still cannot start (no free slot, the express slot taken) asks the lowest-priority running
   * card of its project to keep its work and yield its slot at its next turn boundary; that card resumes once the
   * fix has ended. A fix that waits for something else (a lease, a dependency) pauses nobody.
   */
  private preemptForUrgent(cardsBy: Map<string, Card[]>): void {
    if (this.diskLow || !this.expressBusy()) return;
    const parked = new Set(this.runner.parkedCards().map((p) => `${p.project}/${p.card}`));
    for (const [key, finder] of this.urgent) {
      const [slug, id] = key.split("/") as [string, string];
      const cards = cardsBy.get(slug);
      if (!cards || this.running.has(key)) continue;
      // The card that found the bug parks and frees its own slot first: until then, nobody else is paused.
      if (this.running.has(finder) && !parked.has(finder)) continue;
      const asked = this.preempting.get(key);
      if (asked) {
        const [p, c] = asked.split("/") as [string, string];
        if (this.running.has(asked) && this.runner.pauseRequested(p, c)) continue;
      }
      const eligible = this.economy.eligible(slug);
      if (!this.pick(cards, eligible, (c) => c.id === id)) continue;
      const candidates = this.runner
        .pausable()
        .filter((c) => c.project === slug && `${slug}/${c.id}` !== this.express);
      const victim = pickPreemptable(candidates, cards);
      if (!victim || !this.runner.requestPause(slug, victim.id, [id])) continue;
      this.preempting.set(key, `${slug}/${victim.id}`);
      this.noteForHead(
        slug,
        `${victim.id} yields its slot to ${id}, a fix for a bug that blocks every card.`,
      );
    }
  }

  private markStarted(cardsBy: Map<string, Card[]>, slug: string, id: string): void {
    cardsBy.set(
      slug,
      (cardsBy.get(slug) ?? []).map((c) => (c.id === id ? { ...c, status: "in_progress" } : c)),
    );
  }

  private runningIn(project: string): string[] {
    return [...this.running.keys()]
      .filter((k) => k.startsWith(`${project}/`))
      .map((k) => k.split("/")[1] as string);
  }

  /** The control loop: the economy's stop/resume and Always Feasting, then fill free agent slots by fair share. */
  async tick(): Promise<FeastState> {
    if (this.recovering) await this.recovering;
    const s = this.d.settings.get();
    // A plan changed in Settings clears that runtime's readings before anything plans on them.
    for (const runtime of RUNTIMES) this.usage.followPlan(runtime);
    const projects = this.projects.list();
    const slugs = projects.map((p) => p.slug);
    // Offline (FIX-77): nothing new starts; held cards resume first once the connection is back.
    const offline = this.connectivity.isOffline();
    if (offline) {
      if (!this.offlineTicked) this.d.log?.warn(this.connectivity.statusLine() ?? "offline");
      this.offlineTicked = true;
    } else {
      this.offlineTicked = false;
      await this.resumeHeld();
      await this.startDueRetries(projects);
    }
    this.resumeMigrations(projects);
    await this.readQuotas(false);
    const plan = this.economy.assess(slugs, this.running.size, (p) => this.runningIn(p).length > 0);

    // A project whose cards cannot be read is left out, never read as empty: what waits on its cards (cards a
    // restart interrupted, urgent fixes) is kept for a later tick, and resumeRecovered reads it again and reports.
    const cardsBy = new Map<string, Card[]>();
    for (const p of projects) {
      if (!this.economy.hungry(p.slug)) continue;
      const cards = await this.cards(p).catch(() => null);
      if (cards) cardsBy.set(p.slug, cards);
    }
    const startableIn = (slug: string) =>
      this.pick(cardsBy.get(slug) ?? [], this.economy.eligible(slug)) !== undefined;
    const states = this.economy.states(slugs, startableIn);

    const runnableIn = (slug: string, cards: Card[]) => {
      const eligible = this.economy.eligible(slug);
      const unproduced = unproducedContracts(cards);
      return (c: Card) => heartKind(c) === null && !unproduced.has(c.id) && eligible(c);
    };
    const startable = states
      .filter((x) => x.eating)
      .reduce((sum, x) => {
        const cards = cardsBy.get(x.project) ?? [];
        return (
          sum +
          pickBatch(this.schedulingInput(cards), s.scheduler.maxAgents, runnableIn(x.project, cards)).length
        );
      }, 0);
    // Parked cards wait with their slots free; those whose awaited cards ended take theirs back first.
    await this.resumeParked(projects, cardsBy);
    const active = this.activeCount();
    const signals = this.signals();
    // Cards a restart interrupted can start whether or not their project eats: they count as startable too (an
    // eating project's may be counted twice, which only raises a ceiling maxAgents still caps).
    const decision = decideParallelism(active, startable + this.resumeList().length, signals, s.scheduler);
    const diskLow = diskLimit(signals.freeDiskGb, s.scheduler.minFreeDiskGb);
    if (diskLow && !this.diskLow) {
      this.machineProblem("ENOSPC", "scheduler", `No new card starts: ${diskLow}.`, "disk.low");
      // Clean what can go now rather than within the hour (principle 7).
      void this.sweepDisk();
    }
    this.diskLow = diskLow;

    // A self-update is due: nothing new starts, so the running work drains and the heart restarts on the new code.
    const holding = offline || this.updater.holding();
    // Cards a restart interrupted take the free slots before anything new starts.
    const free = holding ? 0 : await this.resumeRecovered(projects, cardsBy, decision.allowed - active);
    let slots = holding ? 0 : this.startUrgent(projects, cardsBy, free);
    while (slots > 0) {
      const slug = this.economy.next(states);
      if (!slug) break;
      const st = states.find((x) => x.project === slug);
      const card = this.pick(cardsBy.get(slug) ?? [], this.economy.eligible(slug));
      if (!st) break;
      if (!card) {
        st.hasStartable = false;
        continue;
      }
      this.launch(projects.find((p) => p.slug === slug) as Project, card);
      this.markStarted(cardsBy, slug, card.id);
      // An eat paused for quota tries one card per interval.
      this.economy.probed(slug);
      st.eating = this.economy.hungry(slug);
      st.cost += 0.000001; // avoid starving others within the same tick
      st.hasStartable = st.eating && startableIn(slug);
      slots--;
    }
    this.economy.endProbes();
    // One scheduling round: the cards still waiting for a write scope count it, and age (FIX-87).
    if (!holding)
      for (const st of states.filter((x) => x.eating)) {
        const cards = cardsBy.get(st.project) ?? [];
        const plan = planBatch(
          this.schedulingInput(cards),
          s.scheduler.maxAgents,
          runnableIn(st.project, cards),
        );
        this.scopeWaits.round(st.project, plan.waiting);
      }
    if (!holding) {
      this.startExpress(projects, cardsBy);
      this.preemptForUrgent(cardsBy);
      // A lessons pull request is a card start like any other: only where the economy allows one.
      if (!diskLow)
        this.lessons.publishDue((c) => this.economy.hungry(c.project) && this.economy.eligible(c.project)(c));
    }

    this.economy.finish(slugs, (p) => this.runningIn(p).length > 0, states);
    this.continuePausedInterviews();
    // lick all opens the next interviews once a slot is free and the session window allows it (ADR 0030).
    if (!holding) await this.interviews.pumpAll();
    await this.digest.maybeSend().catch((e) => this.problem(e, "digest"));
    const feast = this.economy.view(
      states,
      (p) => this.runningIn(p),
      { running: this.running.size, allowed: decision.allowed, limitedBy: decision.limitedBy },
      plan,
    );
    this.hub.publish({ type: "feast.updated", feast });
    // Before the self-update, which may take minutes: the report says "updating" meanwhile.
    this.lastTickAt = this.now();
    if (!offline) await this.updater.maybeUpdate().catch((e) => this.problem(e, "self-update"));
    return feast;
  }

  /**
   * Blocked cards whose automatic retry is due go back to Ready and continue on their branch with the cause in their
   * retry brief (ADR 0040). The tick polls the stored due times: no timer outlives a tick.
   */
  private async startDueRetries(projects: Project[]): Promise<void> {
    for (const due of this.recovery.due()) {
      const project = projects.find((p) => p.slug === due.project);
      try {
        if (!project) {
          this.recovery.clearPending(due.project, due.card, "its project is no longer registered");
          continue;
        }
        if (this.running.has(`${project.slug}/${due.card}`)) continue;
        const card = (await this.cards(project)).find((c) => c.id === due.card);
        if (card?.status !== "blocked") {
          // Retried, cancelled or finished meanwhile: nothing is left to retry.
          if (!card || card.status === "done" || card.status === "cancelled")
            this.recovery.drop(project.slug, due.card);
          else this.recovery.clearPending(project.slug, due.card);
          continue;
        }
        const n = due.attempts[due.cause] ?? 1;
        // Cleared first: a failure below must not retry it on every tick.
        this.recovery.clearPending(project.slug, card.id);
        await this.runner.prepareRetry(
          project,
          card,
          `Automatic retry ${n} for cause \`${due.cause}\` (ADR 0040).`,
          "branch",
          { cause: due.cause, blocked: due.reason },
        );
        await this.setCardStatus(project, card, "ready");
      } catch (e) {
        this.recovery.clearPending(
          due.project,
          due.card,
          `the automatic retry failed: ${String(e).slice(0, 200)}`,
        );
        this.problem(e, `retrying ${due.card} automatically`);
      }
    }
  }

  /**
   * Cards held while offline that no run of this process holds (it ended held, or the heart restarted meanwhile):
   * each starts again, on its branch and in its worktree, and resumes its fang's session (FIX-77).
   */
  async resumeHeld(): Promise<string[]> {
    if (this.connectivity.isOffline()) return [];
    const resumed: string[] = [];
    for (const h of this.connectivity.held()) {
      const key = `${h.project}/${h.card}`;
      if (this.running.has(key)) continue;
      const project = this.projects.list().find((p) => p.slug === h.project);
      const card = project ? this.cachedCard(h.project, h.card) : null;
      this.connectivity.release(h.project, h.card);
      if (!project || !card || card.status === "done" || card.status === "cancelled") continue;
      // An approved card held during its merge merges on; any other held card runs again from its session.
      if (
        (card.status === "awaiting_approval" || card.status === "merging") &&
        this.runner.canResumeApproval(project.slug, card.id)
      )
        this.resumeApproval(project, card);
      else this.launch(project, card);
      resumed.push(key);
    }
    return resumed;
  }

  /** What the apps show about the connection (FIX-77). */
  connectivityState(): ConnectivityState {
    const since = this.connectivity.offlineSince();
    return {
      offlineSince: since ? since.toISOString() : null,
      offlineSinceClock: since ? clock(since) : null,
      heldCards: this.connectivity.held().length,
      queuedWrites: this.connectivity.queued().length,
    };
  }

  /** Card keys currently executing (project/card). */
  runningCards(): string[] {
    return [...this.running.keys()];
  }

  /** Wait for every running card (tests). */
  async idle(): Promise<void> {
    while (
      this.running.size > 0 ||
      this.adoptions.size > 0 ||
      this.continuing.size > 0 ||
      this.lessons.running().length > 0
    )
      await Promise.allSettled([
        ...this.running.values(),
        ...this.adoptions,
        ...this.continuing,
        ...this.lessons.running(),
      ]);
    await this.interviews.idle();
  }

  // ---------- notifications ----------

  notify(event: EventName, title: string, body: string, url?: string): void {
    void this.notifier.emit(event, title, body, url).catch(() => {});
  }

  private problem(e: unknown, where = "heart"): void {
    void this.reportProblem(e, where);
  }

  /**
   * A problem of the heart itself: notified, and filed once as a FIX card in boros's own project for the source file
   * it came from, so it gets fixed without anyone watching. Never throws.
   */
  async reportProblem(e: unknown, where = "heart"): Promise<void> {
    const message = e instanceof Error ? e.message : String(e);
    // Offline is no problem of boros (FIX-77): one notification for the whole outage, none per failed call.
    if ((await this.connectivity.failed(e)) === "offline") {
      this.d.log?.warn(`offline: ${where}: ${message}`);
      return;
    }
    const code = environmentCode(e);
    if (code) {
      this.machineProblem(code, where, message);
      return;
    }
    this.notify("heart.problem", `Problem in ${where}`, message.slice(0, 300));
    await this.fileProblem(e, where, message).catch((err: unknown) =>
      this.d.log?.warn(
        `could not file a card for a heart problem: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /**
   * The machine or the network failed (principle 7): a warning, never a FIX card, at most once per code per hour so
   * a full disk does not notify on every write. Logged every time.
   */
  private machineProblem(
    code: string,
    where: string,
    message: string,
    event: "machine.problem" | "disk.low" = "machine.problem",
  ): void {
    this.d.log?.warn(`machine problem in ${where} (${code}): ${message}`);
    const key = `${event}.${code}`;
    const last = Date.parse(this.d.db.kvGet(key) ?? "");
    const now = this.now();
    if (Number.isFinite(last) && now.getTime() - last < MACHINE_PROBLEM_EVERY_MS) return;
    this.d.db.kvSet(key, now.toISOString());
    this.notify(event, `Machine problem in ${where}: ${code}`, message.slice(0, 300));
  }

  private async fileProblem(e: unknown, where: string, message: string): Promise<void> {
    const root = resolve(this.d.paths.repo);
    const project = this.projects.list().find((p) => p.repos.some((r) => resolve(r.path) === root));
    const repo = project?.repos.find((r) => resolve(r.path) === root);
    if (!project || !repo) return;
    const stack = e instanceof Error ? (e.stack ?? "") : "";
    const path = stack
      .split("\n")
      .map((l) => /((?:\/|[A-Za-z]:\\)[^():\s]+):\d+:\d+/.exec(l)?.[1])
      .find((f): f is string => !!f && f.startsWith(root + sep) && !f.includes("node_modules"));
    if (!path) return;
    const file = relative(root, path).split(sep).join("/");
    // Paths and numbers vary between occurrences of one problem: the key ignores them.
    const shape = `${where}|${message.replace(/\S*\/\S+/g, "<path>").replace(/\d+/g, "#")}`;
    const key = `problem.filed.${createHash("sha1").update(shape).digest("hex").slice(0, 16)}`;
    if (this.d.db.kvGet(key)) return;
    const all = await this.backend.listCards(project);
    const title = `Heart problem in ${where}: ${message.replace(/\s+/g, " ").slice(0, 80)}`;
    const open = all.filter((c) => c.status !== "done" && c.status !== "cancelled");
    if (open.some((c) => sameProblem({ title, path: file }, c))) {
      this.d.db.kvSet(key, "duplicate");
      return;
    }
    const draft: Card = {
      id: draftId(repo.name),
      title,
      project: project.slug,
      repo: repo.name,
      type: "fix",
      risk: "low",
      status: "ready",
      version: "v1",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: [file],
      tokenBudget: 100_000,
      acceptance: [
        `The heart no longer reports this problem in ${where}: ${message.slice(0, 300)}`,
        "A test reproduces the problem and passes after the fix.",
        "The project's checks pass.",
      ],
      references: [],
      createdAt: this.now().toISOString(),
    };
    const card = await this.backend.createCard(project, {
      ...draft,
      risk: effectiveRisk(draft, project.slug),
    });
    this.d.db.kvSet(key, card.id);
    await this.backend
      .comment(
        project,
        card,
        `### Found by the heart\n\n${where}: ${message}\n\n\`\`\`\n${stack.split("\n").slice(0, 12).join("\n")}\n\`\`\``,
      )
      .catch(() => {});
    this.noteForHead(project.slug, `A problem of the heart became ${card.id}: ${title}.`);
  }

  /** Scopes leased right now (for the UI). */
  leases(): Array<{ project: string; card: string; scopes: string[] }> {
    return this.d.db
      .all<{ project: string; card_id: string; scopes: string }>("SELECT * FROM leases")
      .map((r) => ({
        project: r.project,
        card: r.card_id,
        scopes: (JSON.parse(r.scopes) as Array<{ repo: string; glob: string }>).map(
          (x) => `${x.repo}:${x.glob}`,
        ),
      }));
  }

  /** Model switch from the chat selector (decision 34). */
  switchModel(sessionId: string, runtime: RuntimeId, tier: Tier): SessionInfo {
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if (info.kind === "head") return this.reviveChat(sessionId, { runtime, tier });
    if (info.kind === "global")
      return this.head(info.project, { runtime, tier }, this.conversationOf(sessionId));
    throw new Error(
      "A running card switches model through a handoff: pause it (bask), then resume with another model.",
    );
  }

  static scopeLabel(scope: string, repo: string): string {
    const s = parseScope(scope, repo);
    return `${s.repo}:${s.glob}`;
  }
}

interface PendingHeadAction {
  project: string | null;
  /** The chat whose head sent it: its result, rejection or confirmation shows there. */
  sessionId: string | null;
  action: HeadAction;
  /** An adoption needs a tap in the chat; the rest needs Face ID / Touch ID. */
  confirm: "tap" | "biometric";
  /** What the user is asked to confirm. */
  summary: string;
}

export type PendingAction = { id: string } & (
  | PendingHeadAction
  | {
      project: string;
      /** The fang that asked. */
      sessionId: string | null;
      confirm: "biometric";
      summary: string;
      action: { action: "write_request"; request: import("@boros/shared").WriteRequest };
    }
  | {
      project: string;
      sessionId: string | null;
      confirm: "tap";
      summary: string;
      action: {
        action: "widen_scope";
        request: { card: string; paths: string[]; question: string };
      };
    }
);

/** What update_card may change on a backlog card; the rest is decided when it is promoted (ADR 0020). */
const BACKLOG_CHANGES: ReadonlySet<string> = new Set<keyof CardChanges>([
  "title",
  "description",
  "acceptance",
  "dependsOn",
  "lane",
  "priorityCritical",
]);

/** One `boros-action` block of a head's message: its action, or why it was refused. */
type HeadBlock = { action: HeadAction } | { name: string; refused: string; cards: ActionCards };

/**
 * The order a message's blocks run in. Cancelling is what loses work, so it runs once everything it may depend on had
 * its turn; commands come after it, so they act on the board the message leaves behind.
 */
function inRunOrder(blocks: HeadBlock[]): HeadBlock[] {
  const rank = (b: HeadBlock): number => {
    if (!("action" in b)) return 0;
    if (b.action.action === "run_command") return 2;
    return b.action.action === "cancel_card" ? 1 : 0;
  };
  return [...blocks].sort((a, b) => rank(a) - rank(b));
}

/** An action of a message that did not happen, and why. */
interface FailedAction {
  name: string;
  why: string;
  cards: ActionCards;
}

/** How a rejection names an action and, for cards, the ids it concerns. */
function actionName(action: string, ids: string[]): string {
  return ids.length > 0 ? `Action ${action} (${ids.join(", ")})` : `Action ${action}`;
}

/** The parts of a refused block worth naming; anything unexpected in them is ignored. */
const RefusedBlock = z.object({
  action: z.string().max(40).catch("unknown"),
  card: z.string().max(40).optional().catch(undefined),
  cards: z.array(z.object({ id: z.string().max(40).optional() }).catch({})).catch([]),
});

/** Why one block was refused, naming its action and the offending cards as far as the block can be read. */
function refusedBlock(block: string, error: string): HeadBlock {
  const body = block.replace(/^```boros-action\s*\n|\n```$/g, "");
  // Escaped line breaks would otherwise glue themselves to a card id.
  const names = namedCards(body.replace(/\\[nrt]/g, " "));
  const refused = (action: string, ids: string[], all: string[] = ids): HeadBlock => ({
    name: actionName(action, ids),
    refused: error,
    cards: { changes: all, names },
  });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Not JSON (the error says so): pick the names out of the text.
    const action = /"action"\s*:\s*"(\w{1,40})"/.exec(body)?.[1] ?? "unknown";
    const ids = [...body.matchAll(/"(?:id|card)"\s*:\s*"([\w?-]{1,40})"/g)].map((m) => m[1] ?? "");
    return refused(action, ids);
  }
  const read = RefusedBlock.safeParse(json);
  if (!read.success) return { name: "Action", refused: error, cards: { changes: [], names } };
  const { action, card, cards } = read.data;
  const faulty = new Set([...error.matchAll(/\bcards\.(\d+)/g)].map((m) => Number(m[1])));
  const known = (ids: Array<string | undefined>): string[] => ids.filter((id) => id !== undefined);
  return refused(
    action,
    known([card, ...cards.filter((_, i) => faulty.size === 0 || faulty.has(i)).map((c) => c.id)]),
    // The whole block is refused: none of its cards is created or changed.
    known([card, ...cards.map((c) => c.id)]),
  );
}

/** `parseActions` one block at a time, in the message's order, so that each rejection can say what it refused. */
function readActions(text: string): HeadBlock[] {
  return (text.match(/```boros-action\s*\n[\s\S]*?\n```/g) ?? []).flatMap((block) => {
    const { actions, errors } = parseActions(block);
    return [...actions.map((action) => ({ action })), ...errors.map((error) => refusedBlock(block, error))];
  });
}

/** One line the user reads before confirming a head action. */
export function describeAction(action: HeadAction): string {
  switch (action.action) {
    case "run_command":
      return `Run \`${commandLine(action)}\``;
    case "reply_fang":
      return `Answer ${action.card}'s fang: "${action.text}"`;
    case "cancel_card":
      return `Cancel ${action.card}: ${action.reason}`;
    case "close_card":
      return `Close ${action.card} as done (already in ${action.commit}): ${action.reason}`;
    case "retry_card":
      return action.from === "scratch"
        ? `Restart ${action.card} from scratch, closing its pull request: ${action.reason}`
        : `Retry ${action.card} from its existing branch: ${action.reason}`;
    case "update_card": {
      const c = action.changes;
      const parts = [
        c.title !== undefined ? `title "${c.title}"` : "",
        c.description !== undefined ? `description: ${c.description}` : "",
        c.tokenBudget !== undefined ? `budget ${c.tokenBudget.toLocaleString("en")} tokens` : "",
        c.dependsOn ? `depends on ${c.dependsOn.join(", ") || "nothing"}` : "",
        c.consumes ? `consumes ${c.consumes.join(", ") || "nothing"}` : "",
        c.produces ? `produces ${c.produces.join(", ") || "nothing"}` : "",
        c.writeScope ? `write scope ${c.writeScope.join(", ")}` : "",
        c.acceptance ? `acceptance criteria:\n${c.acceptance.map((a) => `  - ${a}`).join("\n")}` : "",
        c.lane ? `lane ${c.lane}` : "",
        c.priorityCritical !== undefined ? `priority ${c.priorityCritical ? "critical" : "normal"}` : "",
      ].filter(Boolean);
      return `Update ${action.card} (${action.reason}): ${parts.join("; ")}`;
    }
    case "promote_card": {
      const f = action.fields;
      return [
        `Promote ${action.card} from the backlog to Ready: risk ${f.risk}`,
        `budget ${f.tokenBudget.toLocaleString("en")} tokens`,
        `write scope ${f.writeScope.join(", ")}`,
        f.dependsOn?.length ? `depends on ${f.dependsOn.join(", ")}` : "",
        `acceptance criteria:\n${f.acceptance.map((a) => `  - ${a}`).join("\n")}`,
      ]
        .filter(Boolean)
        .join("; ");
    }
    case "release":
      return `Release ${action.version}`;
    case "start_rescue":
      return `Start a rescue: ${action.goal}`;
    case "adopt_items":
      return `Adopt ${action.items.join(", ")} from the prey${action.repo ? ` in ${action.repo}` : ""}: the heart copies them unchanged in one pull request (review and CI, no fang)`;
    case "create_project":
      return `Create project ${action.slug}`;
    case "register_project":
      return `Adopt project ${action.slug}`;
    case "create_cards": {
      const where = action.project ? ` in ${action.project}` : "";
      return [`Create ${action.cards.length} card(s)${where}:`, ...action.cards.map(describeNewCard)].join(
        "\n",
      );
    }
    case "fetch_reference":
      return `Fetch ${action.github}@${action.ref}`;
  }
}

/** One card of a create_cards, with what the user approves by confirming it. */
function describeNewCard(c: BacklogNewCard | ReadyNewCard): string {
  if ("backlog" in c) return `${c.id} "${c.title}": ${c.backlog} backlog; ${c.description}`;
  return [
    `${c.id} "${c.title}": risk ${c.risk}`,
    `budget ${c.tokenBudget.toLocaleString("en")} tokens`,
    `write scope ${c.writeScope.join(", ")}`,
    `depends on ${c.dependsOn.join(", ") || "nothing"}`,
    `acceptance criteria:\n${c.acceptance.map((a) => `  - ${a}`).join("\n")}`,
  ].join("; ");
}

const BOROS_HEAD_TITLE = "Boros Head";
/** Statuses a digest lists as failures (blocked) or parked cards. */
const DIGEST_STUCK: CardStatus[] = ["blocked", "needs_decision", "awaiting_approval"];

/** Where a head's audited actions can be undone, appended to what it is told. */
function auditNote(ids: string[]): string {
  return ids.length === 0 ? "" : ` The user audits it in the digest and may undo it (${ids.join(", ")}).`;
}

/**
 * The cards of one create_cards in an order where each comes after the cards of the batch it depends on, so their
 * issue references are known when it is created. A cycle cannot be created.
 */
function creationOrder<T extends { id: string; dependsOn?: string[] }>(cards: T[], batch: Set<string>): T[] {
  const out: T[] = [];
  const placed = new Set<string>();
  let left = [...cards];
  while (left.length > 0) {
    const ready = left.filter((c) => (c.dependsOn ?? []).every((d) => !batch.has(d) || placed.has(d)));
    if (ready.length === 0)
      throw new Error(
        `cards of one action depend on each other in a cycle: ${left.map((c) => c.id).join(", ")}`,
      );
    for (const c of ready) {
      out.push(c);
      placed.add(c.id);
    }
    left = left.filter((c) => !placed.has(c.id));
  }
  return out;
}

/**
 * A new card's id until its issue exists (ADR 0035): the backend gives it `<repo>#<number>`. Rescues (ADR 0014),
 * adoptions (ADR 0016) and lessons pull requests (FIX-64) are cards the heart runs itself: see heartKind.
 */
const draftId = (repo: string): string => issueCardId(repo, 0);

/** Set once a project's cards were listed in full, so an empty cache of it means it has none. */
const listedKey = (project: string): string => `cards-listed:${project}`;
/** kv key of the cards a restart interrupted, which the tick starts again (FIX-65). */
const RESUME_KEY = "restart.resume";

/** Statuses of a card that reaches its end without anyone acting: it may track a blocking bug. */
const RUNS_BY_ITSELF: ReadonlySet<CardStatus> = new Set<CardStatus>([
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "awaiting_approval",
  "merging",
]);

/** What the user may edit, by the card's status. */
const EDITABLE = {
  backlog: ["title", "description", "lane"],
  ready: ["title", "description", "tokenBudget", "priorityCritical"],
} as const;

/** Rounds of questions the judge answers in a row for an autonomous chat before one waits for the user. */
const AUTONOMOUS_ROUNDS = 8;

/** The commands the heart runs: the shared ones, `lick all` / `lick stop` (ADR 0030) and `resume`. */
export type HeartCommand = Command | "lick" | "resume";
