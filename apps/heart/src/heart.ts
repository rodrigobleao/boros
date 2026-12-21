import { resolve } from "node:path";
import { BOROS_SLUG } from "@boros/shared";
import { AnalysisStore } from "./analysis/analysis";
import { Archive, archiveIn } from "./archive/archive";
import { Autopilot } from "./autopilot/autopilot";
import { approvalOf, approvalQuestion, proposeRemedy } from "./autopilot/remedy";
import { CiHealth } from "./ci/health";
import { MainHealthStore, type MainState } from "./ci/main-health";
import { Connectivity } from "./connectivity/connectivity";
import { Hub } from "./core/hub";
import { CardAliases, CardIds } from "./db/card-ids";
import { DecisionLedger } from "./decisions/ledger";
import { DecisionService } from "./decisions/service";
import { type DetectorRegistry, EventWindow, heartDetectors, type TickInput } from "./detectors";
import { DigestService } from "./digest/digest";
import type { UndoLog } from "./digest/undo-log";
import { EventConsumers } from "./events/consumers";
import { RecordingEconomy, RecordingUsageTracker } from "./events/feast";
import { EventLog } from "./events/log";
import { SystemEvents } from "./events/system";
import type { Economy } from "./feast/economy";
import type { UsageTracker } from "./feast/usage";
import { QuotaWakeups } from "./feast/wakeups";
import { Git } from "./git";
import { MigrationStore } from "./github/migration-store";
import { BREAKER_TRIAL_CONSUMER, settleTrialOn, trialFate } from "./heart/breaker-trial";
import { quietNote } from "./heart/card-changes";
import { mixins } from "./heart/mixins";
import { type HeartMethods, heartModules, initHeartModules } from "./heart/registry";
import { IdeaStore } from "./ideas/store";
import "./heart/registry-modules";
import { SPEND_ALARM_TITLE, SpendAlarm, wakeHeadWith } from "./heart/spend-alarm";
import {
  defaultAgentTempDirs,
  type HeartDeps,
  type JudgeWait,
  type PendingHeadAction,
  type ResearchRun,
} from "./heart/support";
import { Incidents } from "./incidents";
import { InterviewQueue } from "./interviews/queue";
import { Janitor } from "./janitor/janitor";
import { DenialTracker } from "./judge/denials";
import { Judge } from "./judge/judge";
import { Grooming, GroomingUndoLog } from "./loops/grooming";
import { memoryFor } from "./memory/inject";
import { usageAllowsNarration } from "./narrator/budget";
import { narrationLanguage } from "./narrator/language";
import { NARRATOR_CONSUMER, Narrator } from "./narrator/narrator";
import { sessionWriter } from "./narrator/writer";
import { Notifier } from "./notifications/notifier";
import { Operator } from "./operator";
import { processPaths } from "./paths";
import { AdoptService } from "./pipeline/adopt";
import { ciFixProtocol } from "./pipeline/ci-fix";
import { CiRecord } from "./pipeline/ci-record";
import { conflictProtocol, RecoveryStore } from "./pipeline/recovery";
import { RescueService } from "./pipeline/rescue";
import { CardRunner } from "./pipeline/runner";
import { setFinalRound } from "./pipeline/runner/rescue-round";
import { SpecDocsService } from "./pipeline/spec-docs";
import { PreyService } from "./prey/service";
import { projectContext } from "./project/context";
import { LessonStore, LessonsService } from "./project/lessons";
import { References } from "./project/references";
import { Projects } from "./projects";
import { Provisioner } from "./provisioning/provisioner";
import { APPROVAL_BATCH_MS, ApprovalNotices } from "./queue/notices";
import { MergeQueue } from "./queue/queue";
import { QueueStore } from "./queue/store";
import { CachedBackend, QueuedWrite } from "./reconcile/cached-backend";
import { Reconciler } from "./reconcile/reconciler";
import { githubReleaseHost } from "./release/host";
import { ReleaseService } from "./release/release";
import { RunLog } from "./runs/runs";
import { gatedReleaseHost } from "./safety/release-gate";
import { Safety } from "./safety/safety";
import { BiteQueue } from "./scheduler/bite-queue";
import { ErrorBudget } from "./scheduler/budget-policy";
import { ConflictFeedback } from "./scheduler/feedback";
import { RepoFiles } from "./scheduler/repo-files";
import { parseScope } from "./scheduler/scope";
import { SpecGate, specOnDefaultBranch } from "./scheduler/spec-gate";
import { ScopeWaits } from "./scheduler/waits";
import { MemoryKeyStore } from "./secrets/keys";
import { KeyProxy } from "./secrets/proxy";
import { type Build, readBuild } from "./server/health";
import { Instructions } from "./sessions/instructions";
import { SessionManager, tempIn } from "./sessions/manager";
import { prefixLines } from "./sessions/prompt-size";
import { computeSlos } from "./slo/slo";
import { parseTagDates, sloInputs } from "./slo/sources";
import { StatusBoard } from "./status/board";
import { DbStepJournal } from "./supervision/journal";
import { PsProcessTable } from "./supervision/processes";
import { SessionSupervision } from "./supervision/sessions";
import { SweepLedger } from "./sweep/ledger";
import { SweepService } from "./sweep/service";
import { heartService } from "./update/heart-service";
import { blockedReleases } from "./update/release-checkout";
import { failedBoots } from "./update/rollback";
import { replacesSupervisor } from "./update/supervisor-change";
import { Updater } from "./update/updater";
import { recordReady, UsageMetricsReader } from "./usage-metrics";
import { WATCHES_CONSUMER, Watches } from "./watches/watches";

export type { HeartMethods } from "./heart/registry";
export type { HeartCommand, HeartDeps, HeartLog, PendingAction } from "./heart/support";

/** What the heart takes besides HeartDeps: the API-key proxy (HEART-57), listening, with the Keychain behind it. */
export interface HeartSecrets {
  /** Absent: a proxy that does not listen and has no keys, so sessions on `apiKey` AIs fail over at once. */
  apiKeys?: KeyProxy;
}
export { describeAction } from "./heart/support";

/**
 * The heart: composition root and control loop. Owns the heads, the scheduler tick, the Feast, Always Feasting,
 * commands and the privileged actions heads may request.
 *
 * Its methods live in `heart/`, one module per subject (HEART-106), and each module registers itself
 * (`heart/registry.ts`, HEART-176): add code to the subject's module or a new one, never here.
 */
export class Heart extends mixins<HeartMethods>(...heartModules()) {
  readonly hub = new Hub();
  /** The append-only event log and its named consumers (ADR 0072). */
  readonly events: EventLog;
  readonly eventConsumers: EventConsumers;
  /** Watches and goals of the heads, evaluated by one consumer of the log (boros#797). */
  readonly watches: Watches;
  /** Narrates each event of the log (boros#314). */
  readonly narrator: Narrator;
  /** Records the heart's lifecycle, eats, quota, holds, commands, user messages and notifications. */
  readonly systemEvents: SystemEvents;
  /** The version in `heart.started`, until `heart.stopped` is recorded; null otherwise. */
  startedAs: { version: string | null } | null = null;
  readonly projects: Projects;
  readonly sessions: SessionManager;
  /** Swaps sessions' tokens for API keys on the loopback (HEART-57). */
  readonly apiKeys: KeyProxy;
  readonly usage: UsageTracker;
  /** The usage screen's numbers (GET /api/usage). */
  readonly usageMetrics: UsageMetricsReader;
  readonly notifier: Notifier;
  readonly runner: CardRunner;
  /** The merge queue every card merges through (FIX-57), and the approval requests told together. */
  readonly queue: MergeQueue;
  readonly approvalNotices: ApprovalNotices;
  readonly instructions: Instructions;
  readonly references: References;
  readonly prey: PreyService;
  readonly economy: Economy;
  readonly provisioner: Provisioner;
  /** The decision ledger (ADR 0025). */
  readonly decisions: DecisionService;
  /** Quick captures kept apart from cards (ADR 0100). */
  readonly ideas: IdeaStore;
  /** Answers fangs' questions and autonomous interviews instead of the user (brain/protocols/judge.md). */
  readonly judge: Judge;
  /** Small findings of fangs (docs drift, cleanups) kept instead of becoming cards (HEART-108). */
  readonly sweep: SweepLedger;
  /** Sweep cards: the ledger's items fixed together, one card per area (HEART-125). */
  readonly sweeps: SweepService;
  /** Card actions heads ran without waiting, with what each card was before (ADR 0026). */
  readonly undoLog: UndoLog;
  /** Each project's digest: what the user audits instead of approving (ADR 0026). */
  readonly digest: DigestService;
  /** `lick all`: backlog interviews, a few card chats at a time (ADR 0030). */
  readonly interviews: InterviewQueue;
  /** Blocked cards' causes and their automatic retries, which the tick starts when due (ADR 0040). */
  readonly recovery: RecoveryStore;
  /** Blocked cards with no automatic retry left climb the escalation ladder instead of waiting (FIX-61). */
  readonly autopilot: Autopilot;
  /** The detector registry (HEART-129): the tick's checks and the system-level signals read from the event log. */
  readonly detectors: DetectorRegistry<TickInput>;
  /** The recent window of the event log the detectors read. */
  readonly eventWindow: EventWindow;
  /** Incidents (HEART-98): one deduplicated incident per open problem the detectors see. */
  readonly incidents: Incidents;
  /** The operator (HEART-130): an incident's opening applies a mechanical remedy or wakes one operator session. */
  readonly operator: Operator;
  /** Nightly grooming (HEART-33, ADR 0104): one grooming session per project and night, as an operator runbook. */
  readonly grooming: Grooming;
  /** What the heart keeps of analysis sessions (HEART-83): their chats, reviews and measured costs. */
  readonly analyses: AnalysisStore;
  /** Cards paused for quota, with when each continues: kept across restarts, resumed by the tick (HEART-23). */
  readonly wakeups: QuotaWakeups;
  /** Cards bites deferred, waiting to start in order; kept across restarts (FIX-69). */
  readonly biteQueue: BiteQueue;
  /** The loop's tick interval, set by start(): no quota pause holds a timer longer, and a later tick is late. */
  tickMs = 5_000;
  /** How long Ready cards have waited for a write scope, and why (FIX-87). */
  readonly scopeWaits = new ScopeWaits();
  /** Each repository's main health and its incident when red (FIX-110). */
  readonly mainHealth: MainHealthStore;
  /** When main's CI was last read, per project/repo; a read under way, so two never overlap. */
  mainCheckedAt = new Map<string, number>();
  mainReads = new Map<string, Promise<MainState | null>>();
  /** A critical fix being filed, per project/repo: a second caller waits for it instead of filing another. */
  mainFixFilings = new Map<string, Promise<void>>();
  /** The last error reading main's CI, per project/repo: logged once. */
  mainWarned = new Map<string, string>();
  /** Cards whose CI failed while main was red, waiting for it to be green (project/card -> repo), and their wake-ups by project/repo. */
  mainWaiting = new Map<string, string>();
  mainWaiters = new Map<string, Array<() => void>>();
  /** Reverts of a red main's culprit under way, by project/repo. */
  reverting = new Map<string, Promise<void>>();
  /** CI incidents: CI that did not run and systemic failures pause the pipeline instead of failing cards (FIX-97). */
  readonly ciHealth: CiHealth;
  /** The CI health probe under way: one at a time, never awaited by the tick. */
  probingCi: Promise<void> | null = null;
  /** Since when each aged card has held its reservation (project/card -> ms), and the releases and cycles logged. */
  reservedSince = new Map<string, number>();
  reservationLogs = new Set<string>();
  /** The conflict-share feedback on each project's shared-file limit (FIX-87). */
  readonly conflictFeedback: ConflictFeedback;
  /** Each checkout's tracked files, where the scheduler finds migrations inside folder scopes (FIX-87). */
  readonly repoFiles: RepoFiles;
  /** Each eat and lick all, and the summary the user sees when it ends (UI-35). */
  readonly runs: RunLog;
  running = new Map<string, Promise<unknown>>(); // key project/card
  /** The card in the express slot (project/card): one critical fix that runs beside the full agent slots. */
  express: string | null = null;
  /**
   * Fixes for a bug that blocks every card (project/card -> the card that found it): they start at once, pausing a
   * running card if needed once the finder has parked and its own slot did not suffice.
   */
  urgent = new Map<string, string>();
  /** Urgent fixes waiting for the running card asked to yield its slot to them (fix key -> paused card key). */
  preempting = new Map<string, string>();
  /** Project slug ("" = global) -> the current Boros Head's session id. */
  heads = new Map<string, string>();
  /** Work that must not overlap, by key (card creation per project). */
  serial = new Map<string, Promise<void>>();
  /** Cards the user's edit is being saved to (project/card): they cannot start meanwhile. */
  editing = new Set<string>();
  mergeChain: Promise<unknown> = Promise.resolve();
  /** Merges holding or waiting for the merge lock: a restart never cuts one. */
  merging = 0;
  timer: NodeJS.Timeout | null = null;
  janitorTimer: NodeJS.Timeout | null = null;
  /** Keeps boros's disk use bounded: leftovers every hour, the disk budget, the footprint (HEART-42). */
  readonly janitor: Janitor;
  pendingActions = new Map<string, PendingHeadAction>();
  /** Head action batches this process runs, so recovery never runs one twice (FIX-104). */
  liveBatches = new Set<string>();
  /** Outcomes of head actions, told to the chat that asked with its next message (session id; `none:<project>` while there is no head). */
  headNotes = new Map<string, string[]>();
  readonly status: StatusBoard;
  readonly rescue: RescueService;
  readonly adopt: AdoptService;
  /** The docs pull requests of the specs heads write (ADR 0036). */
  readonly specDocs: SpecDocsService;
  /** Whether each spec-backed card's spec is on its repository's default branch: none starts before (ADR 0036). */
  readonly specGate: SpecGate;
  readonly cardIds: CardIds;
  /** Old `AREA-N` ids of cards read under their issue reference, and the state moved to it (ADR 0035). */
  readonly cardAliases: CardAliases;
  /** Adoptions running in the background (ADR 0016). */
  adoptions = new Set<Promise<unknown>>();
  /** The periodic lessons pull requests (FIX-64). */
  readonly lessons: LessonsService;
  /** Interviews told to continue after a restart, running in the background (ADR 0030). */
  continuing = new Set<Promise<void>>();
  /** Chats whose quota-paused turn is being sent again. */
  unpausing = new Set<string>();
  /** Research sessions under way, by session id. */
  researches = new Map<string, ResearchRun>();
  /** Judges of head chats waiting for quota. */
  judgeWaits = new Set<JudgeWait>();
  /** How many turns each head chat has had, to tell whether it moved on while its judge waited. */
  headTurns = new Map<string, number>();
  readonly updater: Updater;
  /** boros's own releases: daily, and a patch at once after a rescue or a FIX card (ADR 0042). Null without a host. */
  readonly releases: ReleaseService | null;
  /** Why no new card starts because the disk is low (as of the last tick); null when it has room. */
  diskLow: string | null = null;
  readonly agentTempDirs: string[];
  /** Keeps the card cache in step with GitHub; the tick only reads the cache (HEART-54). */
  readonly reconciler: Reconciler;
  /** The backend everything in the heart writes through: each write is in the card cache at once. */
  readonly backend: CachedBackend;
  /** Progress of card storage migrations, which the backend runs in the background (FIX-48). */
  readonly migrationStore: MigrationStore;
  /** Whether boros reaches the internet; offline, cards are held and GitHub writes wait in order (FIX-77). */
  readonly connectivity: Connectivity<QueuedWrite>;
  /** The last tick was offline: the log says so once per outage. */
  offlineTicked = false;
  /** A tick is under way, and an event asked for one more after it. */
  ticking = false;
  tickAgain = false;
  /** When a tick last completed its scheduling (GET /api/health). */
  lastTickAt: Date | null = null;
  /** The kill switch and each project's circuit breaker (HEART-36); the global kill switch gates remote writes. */
  readonly safety: Safety;
  /**
   * boros's SLO report for the error budget policy (boros#1199): while one is burned, fix cards go first and features
   * yield to them, within slo.burnFeatureSlots (boros#1399).
   */
  readonly errorBudget: ErrorBudget;
  /** The version and commit this process booted on: read at once, as the checkout may move later. */
  readonly build: Promise<Build>;
  /**
   * The recovery after a restart, while it runs: a tick waits for it, so it never takes the cards still cached as
   * running for finished work (which would end an eat that was on before the restart).
   */
  recovering: Promise<unknown> | null = null;

  constructor(readonly d: HeartDeps & HeartSecrets) {
    super();
    this.apiKeys = d.apiKeys ?? new KeyProxy({ keys: new MemoryKeyStore() });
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
    this.connectivity.onChange((online) => {
      const state = online ? "online" : this.connectivity.githubDown() ? "github_down" : "offline";
      this.systemEvents.recordChange("connectivity", state, {
        kind: "connectivity.changed",
        project: "",
        card: null,
        actor: "heart",
        data: { state },
      });
    });
    this.reconciler = new Reconciler({
      backend: d.backend,
      intervalSeconds: () => d.settings.get().github.reconcileSeconds,
      replace: (project, cards) => this.replaceCards(project, cards),
      listed: (project) => this.boardListed(project.slug),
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
        // setCardStatus, the only writer of a status, caches it in the transaction of its event (ADR 0072).
        status: () => {},
        changed: (project) => {
          this.reconciler.touched(project.slug);
          this.wake();
        },
        checked: (project, card, state) => {
          // A green CI ends a card's own failures in its project's circuit breaker; red counts by its verdict (FIX-248).
          this.safety.ci(project.slug, card.id, state);
          this.wake();
        },
      },
      this.connectivity,
    );
    this.projects = new Projects(d.paths.projectsFile);
    // One analysis archive (HEART-162) for what the retention removes: old system events and old sessions.
    const archive = new Archive({
      dir: archiveIn(d.paths.home),
      enabled: () => d.settings.get().archive.enabled,
      report: (e) => this.problem(e, "archive"),
      now: this.now,
    });
    this.events = new EventLog(d.db, {
      now: this.now,
      archive,
      systemRetentionDays: () => d.settings.get().disk.systemEventDays,
    });
    this.eventConsumers = new EventConsumers({
      db: d.db,
      log: this.events,
      report: (e) => this.problem(e, "event log"),
      warn: (m) => d.log?.warn(m),
      now: this.now,
    });
    this.systemEvents = new SystemEvents({
      db: d.db,
      log: this.events,
      warn: (m) => d.log?.warn(m),
    });
    this.systemEvents.followNotifications(this.hub);
    this.safety = new Safety({
      kv: { get: (k) => d.db.kvGet(k), set: (k, v) => d.db.kvSet(k, v) },
      now: this.now,
      settings: () => d.settings.get().safety,
      projects: () => this.projects.list().map((p) => p.slug),
      running: () =>
        [...this.running.keys()].map((key) => {
          const slash = key.indexOf("/");
          return { project: key.slice(0, slash), card: key.slice(slash + 1) };
        }),
      abort: (project, card, reason) => {
        this.runner.abort(project, card, reason);
      },
      eating: (project) => this.economy.eatState(project).state === "eating",
      resumeEat: (project) => this.economy.setEat(project, "eating", null),
      record: (project, note) => {
        this.digest.recordNote(project, note);
        this.hub.publish({ type: "digest.updated", project }, project);
      },
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      // After the current step: a breaker reconcile runs in a transaction, which a tick started inside it could nest.
      changed: () => queueMicrotask(() => this.wake()),
      // A red run of only known-flaky or quarantined tests never moves a breaker (FIX-248).
      knownFlaky: (project, repo, test) => {
        const record = new CiRecord(d.db, this.now);
        return (
          record.isFlakyTest(project, repo, test) || record.isQuarantined(project, repo, test, this.now())
        );
      },
      // What became of a half-open try's card, read from the cache to settle the try (boros#1428).
      trialFate: (project, card) => trialFate(this, project, card),
      // An open main incident; an infrastructure failure on main opens none (boros#1449, boros#1451).
      mainRed: (project) => this.mainHealth.incidents().some((i) => i.project === project),
      problem: (e, where) => this.problem(e, where),
      atomic: (fn) => d.db.tx(fn),
    });
    // The kill switch survives a restart: its gate holds from the first write on (HEART-36). Held weakly, it goes
    // with the heart.
    this.safety.gateRemoteWrites();
    // The SLOs (boros#372) behind the error budget policy (boros#1199): read without waiting, refreshed in the background.
    this.errorBudget = new ErrorBudget({
      now: this.now,
      warn: (m) => d.log?.warn(m),
      report: async () => {
        const t = d.settings.get().slo;
        const tags = await new Git(d.paths.release).tryRun(
          "for-each-ref",
          "--format=%(refname:short) %(creatordate:iso-strict)",
          "refs/tags",
        );
        if (!tags.ok) d.log?.warn(`error budget: could not read the release tags: ${tags.out}`);
        const releases = tags.ok ? parseTagDates(tags.out) : [];
        const deps = { db: d.db, now: this.now, projects: () => this.projects.list().map((p) => p.slug) };
        return computeSlos(sloInputs({ ...deps, releases: () => releases }, t), t);
      },
    });
    // A blocked half-open try opens its project's circuit breaker again; a half-open try back in Ready lets another
    // try. A red main opens the breaker (FIX-248): main.red is told once per incident, whatever restarts come between.
    // A try that ends otherwise (done without a merge, cancelled, gone from the board) is settled by a consumer of the
    // event log (boros#1428).
    this.eventConsumers.register(BREAKER_TRIAL_CONSUMER, (event) => settleTrialOn(this, event));
    // Each event is narrated once, from the log through its own cursor, so a restart loses none (boros#314).
    this.narrator = new Narrator({
      db: d.db,
      write: d.narrate ?? ((input) => sessionWriter(this.sessions)(input)),
      language: () => narrationLanguage((key) => d.db.kvGet(key)),
      mayWrite: () => usageAllowsNarration(this.economy, d.db),
      added: ({ id, project }) => this.hub.publish({ type: "narration.added", project, id }, project),
      warn: (m) => d.log?.warn(m),
      now: this.now,
    });
    this.eventConsumers.register(NARRATOR_CONSUMER, (event) => this.narrator.narrate(event));
    this.watches = new Watches(this.watchDeps());
    this.eventConsumers.register(WATCHES_CONSUMER, (event) => this.watches.handle(event));
    // Time is not an event: the watches' timer lives and ends with the consumers.
    this.watches.start();
    const stopConsumers = this.eventConsumers.stop.bind(this.eventConsumers);
    this.eventConsumers.stop = () => {
      this.watches.stop();
      stopConsumers();
    };
    this.hub.subscribe("*", (msg) => {
      if (msg.type === "notification" && msg.event === "main.red") {
        const project = msg.url?.match(/^\/p\/([^/?#]+)/)?.[1];
        if (project) this.safety.mainRed(project, msg.title);
        return;
      }
      if (msg.type !== "card.updated") return;
      if (msg.status === "blocked") {
        const stop = this.recovery.get(msg.project, msg.cardId);
        if (stop) this.safety.blocked(msg.project, msg.cardId, stop.cause);
      } else if (msg.status === "ready") this.safety.left(msg.project, msg.cardId);
    });
    this.instructions = new Instructions(d.paths.brain);
    this.analyses = new AnalysisStore(d.db);
    this.references = new References(d.paths.references, d.referenceUrl);
    this.prey = new PreyService({ dir: d.paths.prey, db: d.db, github: d.github, now: this.now });
    this.notifier = new Notifier(d.db, this.hub, d.settings, d.paths.vapid, this.now);
    this.usage = new RecordingUsageTracker(
      this.systemEvents,
      d.db,
      this.hub,
      (e, t, b) => this.notify(e, t, b),
      this.now,
      (runtime) => d.settings.get().runtimes[runtime]?.plan ?? "",
    );
    this.usageMetrics = new UsageMetricsReader({
      db: d.db,
      forecasts: () => this.usage.all().flatMap((u) => this.usage.forecasts(u.runtime)),
      now: this.now,
    });
    // The lead time of a card runs from when it first became Ready.
    this.hub.subscribe("*", (msg) => {
      if (msg.type === "card.updated") recordReady(d.db, msg.project, msg.cardId, msg.status, this.now());
    });
    this.economy = new RecordingEconomy(this.systemEvents, {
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
      archive,
      usage: this.usage,
      isolated: d.isolated ?? (() => true),
      brainVersion: this.instructions.version(),
      tempRoot: tempIn(d.paths.home),
      warn: (m) => this.d.log?.warn(m),
      problem: (e) => this.problem(e, "usage ledger"),
      inspector: (project, session) => this.sessionTools(project, session),
      apiKeys: this.apiKeys,
      supervisor: d.supervisor,
      // Fangs, chews and judges (HEART-122), rescues and interviews (HEART-123) are supervised, on the real clock: a
      // stall is measured in real time. Only fangs have work to checkpoint: a rescue's stays in its worktree.
      supervision: new SessionSupervision({
        processes: new PsProcessTable(),
        journal: new DbStepJournal(d.db),
        settings: () => d.settings.get().supervision,
        checkpoint: (sessionId) => this.runner.checkpointAttempt(sessionId),
        warn: (m) => this.d.log?.warn(m),
      }),
      lost: (info, why) =>
        this.notify(
          "heart.problem",
          `Session lost: ${info.title}`,
          `${why}. Its output until then is kept in its transcript.`,
          info.project ? `/p/${info.project}` : undefined,
        ),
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
      // A session that outlived a restart (ADR 0058) still works in its card's folders, though the card is not running.
      runningCards: () => new Set([...this.running.keys(), ...this.sessions.liveCards()]),
      // A checkpointed card resumes in its worktree after the restart (HEART-22).
      checkpointed: () => new Set(this.runner.checkpoints.keys()),
      cardStatus: (project, card) => this.cachedCard(project, card)?.status ?? null,
      removeWorktree: (project, card, path) => this.removeEndedWorktree(project, card, path),
      pruneTranscripts: () => {
        // The hourly sweep also ends the retention of old system events (ADR 0072).
        this.events.prune();
        return this.sessions.pruneTranscripts();
      },
      settings: () => d.settings.get().disk,
      notify: (title, body) => this.notify("disk.cleaned", title, body),
      warn: (m) => this.d.log?.warn(m),
      now: this.now,
    });
    this.ideas = new IdeaStore(d.db, this.now);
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
    // Each entry a nightly grooming action records is marked as grooming's, for the digest (boros#1190).
    this.undoLog = new GroomingUndoLog(d.db, this.now);
    this.digest = new DigestService({
      db: d.db,
      settings: () => d.settings.get().notifications,
      projects: () => this.projects.list().map((p) => p.slug),
      sources: (project) => this.digestSources(project),
      send: (_project, title, body, url) => this.notify("digest.ready", title, body, url),
      now: this.now,
      routineExpiryDays: () => d.settings.get().notifications.routineExpiryDays,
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
      report: (sessionId, wait) => this.sessions.waiting(sessionId, wait),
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
      projectFacts: (project) =>
        [projectContext(project, this.prey, this.d.paths.references), memoryFor(this, project.slug)]
          .filter(Boolean)
          .join("\n\n"),
      warn: (message) => this.d.log?.warn(message),
    });
    this.sweep = new SweepLedger(d.db, this.now);
    this.recovery = new RecoveryStore(d.db, this.now);
    this.recovery.quotaRetryMinutes = () => this.d.settings.get().feast.quotaRetryMinutes;
    this.autopilot = new Autopilot({
      db: d.db,
      now: this.now,
      problem: (e, where) => this.problem(e, where),
      ladder: {
        recovery: (project, card) => this.recovery.get(project, card),
        rescueUsed: (project, card) => this.recovery.rescueUsed(project, card),
        running: (project, card) => this.running.has(`${project}/${card}`),
        current: async (project, card) => (await this.cards(project)).find((c) => c.id === card) ?? null,
        rewrite: async (project, card, brief, record) => {
          await this.runner.prepareRetry(
            project,
            card,
            brief,
            "branch",
            record ? { cause: record.cause, blocked: record.reason } : undefined,
          );
          await this.setCardStatus(project, card, "ready");
        },
        split: async (project, card, reason) => {
          const r = await this.replan(project, card, reason);
          if (!r.ok && r.unsplittable) {
            // A replan of one piece: the card cannot be split, so it gets its final clean round on its branch
            // (ADR 0117) instead of a cancel.
            setFinalRound(this.d.db, project.slug, card.id, "due");
            await this.runner.prepareRetry(
              project,
              card,
              `The autopilot found ${card.id} cannot be split (${r.reason}): its branch and pull request stay, and its next review that asks for changes is fixed once by a stronger AI, the final clean round. ${reason}`,
              "branch",
            );
            await this.setCardStatus(project, card, "ready");
            return r;
          }
          if (!r.ok) return r;
          // The first piece keeps the card's id with a narrower scope: it starts over on a new branch.
          const head = r.pieces[0] ?? card;
          await this.runner.prepareRetry(
            project,
            head,
            `Split by the autopilot (FIX-61): ${reason}`,
            "scratch",
          );
          await this.setCardStatus(project, head, "ready");
          return { ok: true };
        },
        cancel: async (project, card, reason) => {
          await this.cancelCard(project, card, reason);
        },
        propose: (ask) => proposeRemedy({ sessions: this.sessions, warn: (m) => this.d.log?.warn(m) }, ask),
        approve: async (ask, proposal) => {
          const [answer] = await this.judge.judge(approvalQuestion(ask, proposal));
          return approvalOf(answer);
        },
        ask: async (project, card, question, options) => {
          await this.backend
            .comment(
              project,
              card,
              `### boros needs one decision\n\n${question}\n\n${options.map((o) => `- ${o}`).join("\n")}`,
            )
            .catch((e: unknown) => this.problem(e, `posting ${card.id}'s question`));
          this.notify("card.needs_decision", `${card.id} needs you`, question, `/p/${project.slug}/board`);
        },
        note: (project, text) => this.noteForHead(project, text),
        routine: (project, text) => quietNote(this, project, text),
      },
      stall: {
        progress: (project, card) => this.cardProgress(project, card),
        waiting: (project, card) => this.cardWait(project, card),
        nudge: (project, card, reason) => this.stallNudge(project, card, reason),
        killAndResume: (project, card, reason) => this.stallKillAndResume(project, card, reason),
        escalate: (project, card, reason) => this.stallEscalate(project, card, reason),
      },
    });
    this.eventWindow = new EventWindow(d.db, this.events);
    this.incidents = new Incidents({
      db: d.db,
      events: this.events,
      now: this.now,
      quietMinutes: () => d.settings.get().incidents.quietMinutes,
    });
    this.operator = new Operator({
      kv: { get: (key) => d.db.kvGet(key), set: (key, value) => d.db.kvSet(key, value) },
      now: this.now,
      settings: () => d.settings.get(),
      brain: d.paths.brain,
      incidents: this.incidents,
      projectOf: (incident) => {
        const slug = incident.project === "" ? BOROS_SLUG : incident.project;
        return this.projects.list().some((p) => p.slug === slug) ? slug : null;
      },
      // The shadow record is built by HeartOperatorVerify's init, after this constructor: read it per call.
      shadow: { tools: (incident, tools) => this.operatorShadow.tools(incident, tools) },
      hold: (project) =>
        this.safety.killReason(project) ??
        (this.safety.breakers.isOpen(project) ? `the circuit breaker of ${project} is open` : null),
      start: (spec) => this.startOperator(spec),
      send: (sessionId, text) => this.sessions.send(sessionId, text, "heart"),
      end: (sessionId) => this.sessions.end(sessionId),
      tell: (project, text) => this.noteForHead(project, text),
      warn: (line) => d.log?.warn(line),
    });
    this.operator.init();
    this.grooming = new Grooming({
      kv: { get: (key) => d.db.kvGet(key), set: (key, value) => d.db.kvSet(key, value) },
      now: this.now,
      settings: () => d.settings.get(),
      brain: d.paths.brain,
      projects: () => this.projects.list().map((p) => p.slug),
      hold: (project) =>
        this.safety.killReason(project) ??
        (this.safety.breakers.isOpen(project) ? `the circuit breaker of ${project} is open` : null),
      // The budget is built by HeartOperatorLoop's init, after this constructor: read it per call.
      budget: {
        hold: () => this.operatorBudget.hold({ severity: "warning" }),
        charge: (tokens, turns) => this.operatorBudget.charge(tokens, turns),
      },
      start: (spec) => this.startGrooming(spec),
      send: (sessionId, text) => this.sessions.send(sessionId, text, "heart"),
      end: (sessionId) => this.sessions.end(sessionId),
      record: (project, note) => this.digest.recordNote(project, note),
      warn: (line) => d.log?.warn(line),
    });
    this.detectors = heartDetectors(
      {
        watchStalls: (project) => this.autopilot.watchStalls(project, this.cachedCards(project.slug)),
        progressed: (project, card, at) => this.autopilot.stalls.progressedSince(project, card, at),
        checkIdle: (input) => this.checkIdle(input.projects, input.cardsBy, input.holding, input.load),
        idleHolds: (project) => this.autopilot.idle.holds(project),
        breaker: (project) => this.safety.breakers.view(project),
        knownCards: (project) => this.cachedCards(project),
        waitFacts: (project, cards) => this.waitFacts(project, cards),
        claimWaiting: (key) => this.claimWaiting(key),
        actOnWaiting: (project, cases) => this.actOnWaiting(project, cases),
        // The spend-rate alarm (HEART-168): pauses new sessions that are not fangs in the start limiter.
        spend: new SpendAlarm({
          db: d.db,
          now: this.now,
          settings: () => d.settings.get().spend.alarm,
          usage: () => this.usage.all(),
          limiter: this.sessions.limiter,
          // The alarm's alert is its incident's opening notification (ADR 0096); the escalation is an alert of its own.
          notify: (event, title, body) =>
            title === SPEND_ALARM_TITLE
              ? this.tellOpening({ detector: "spend-rate", key: "spend", severity: "critical" }, title, body)
              : this.notify(event, title, body),
          wake: (project, brief) => wakeHeadWith(this, project, brief),
          log: (m) => d.log?.warn(m),
        }).deps(),
        // A role's fixed prompt growing past its 7-day average (HEART-179).
        promptGrowth: {
          limits: () => d.settings.get().detectors.promptGrowth,
          growth: (limits) => this.sessions.promptSizes.growth(limits),
          raised: () => this.sessions.promptSizes.raised(),
          setRaised: (roles) => this.sessions.promptSizes.setRaised(roles),
          // Its warning incident tells it (ADR 0096): one passive notification when the incident opens, and none
          // when the role grows again while that incident is open.
          problem: (title, body) => d.log?.warn(`prompt growth, told by its incident: ${title}: ${body}`),
        },
      },
      () => d.settings.get().detectors,
      (e, where) => this.problem(e, where),
    );
    this.wakeups = new QuotaWakeups(d.db, this.now);
    this.biteQueue = new BiteQueue(d.db, (e) => this.problem(e));
    this.mainHealth = new MainHealthStore(d.db, this.now);
    this.ciHealth = new CiHealth({
      db: d.db,
      now: this.now,
      notify: (event, title, body, url) => this.notify(event, title, body, url),
      // Reads only: straight to the backend, no card cache involved.
      inspect: async (repo, ref) => (await d.backend.inspectCi?.(repo, ref)) ?? null,
      rerun: (project, card, branch) => this.backend.rerunChecks(project, card, branch),
      rerunRef: async (project, repo, ref) => {
        await d.backend.rerunFailedJobs?.(project, repo.name, ref);
      },
      defaultBranch: (repo) => new Git(repo.path).defaultBranch(),
      // A red main's critical fix never waits for a CI incident: every other card waits on it (FIX-110).
      exempt: (project, card) => this.mainFixes(project).includes(card),
      resumeBlocked: (project) => {
        // Cards blocked because CI never ran retry now, past their attempt limit: the cause is gone.
        if (this.recovery.resumeNow(project, ["ci_cancelled"]).length > 0) this.tickSoon();
      },
      log: (message) => d.log?.warn(message),
      ...(d.ciProbeMs !== undefined ? { probeEveryMs: d.ciProbeMs } : {}),
    });
    this.conflictFeedback = new ConflictFeedback(d.db, this.now);
    this.repoFiles = new RepoFiles(this.now, (m) => d.log?.warn(m));
    const lessons = new LessonStore(d.db, this.now);
    this.approvalNotices = new ApprovalNotices(
      (e, t, b, u) => this.notify(e, t, b, u),
      d.approvalBatchMs ?? APPROVAL_BATCH_MS,
    );
    this.queue = new MergeQueue({
      store: new QueueStore(d.db),
      lock: (fn) => this.mergeLock(fn),
      testCombined: (slug, cards) => this.testCombined(slug, cards),
      now: this.now,
      problem: (e, where) => this.problem(e, where),
      // FIX-110's incident is the one record of a red main: the queue pauses on it, never a second culprit search.
      mainIncident: (slug, repo) => this.mainHealth.incident(slug, repo),
      // FIX-97's CI incident is the one record of CI that does not run: the queue waits on it.
      ciPaused: (slug, card) => this.ciHealth.paused(slug, card),
    });
    this.runner = new CardRunner({
      events: this.events,
      queue: this.queue,
      approvalNotices: this.approvalNotices,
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
        this.safety.merged(p.slug, c.id);
        // Main is looked at for a patch release (FIX-230): a fix, perf or heart change waits for the batch window,
        // a critical card of any type is released at once (ADR 0078, FIX-128).
        if (p.slug === BOROS_SLUG) {
          this.releases?.merged();
          if (c.priorityCritical) this.releases?.patchDue();
        }
      },
      notify: (e, t, b, u) => this.notify(this.fangEvent(e, u), t, b, u),
      budgetExtended: (project, card, detail) => {
        this.digest.recordExtension(project.slug, card, detail);
        this.hub.publish({ type: "digest.updated", project: project.slug }, project.slug);
      },
      setCardStatus: (p, c, s, o) => this.setCardStatus(p, c, s, o),
      mergeLock: (fn) => this.mergeLock(fn),
      windowPct: () => this.economy.windowPct(),
      tell: (project, sessionId, text) => this.sessionMessage(project, sessionId, text),
      // A critical card of any type applies without waiting for the batch window (FIX-75, FIX-128).
      merged: (project, card) =>
        this.updater.merged(
          project,
          card.priorityCritical ? `${card.id} is a critical ${card.type}` : undefined,
        ),
      quotaMarginMs: d.quotaMarginMs,
      wakeups: this.wakeups,
      now: this.now,
      tickMs: () => this.tickMs,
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
      ciFixProtocol: () => ciFixProtocol(d.paths.brain),
      mainHealth: {
        red: (project, card) => this.mainRedFor(project, card),
        known: (project, card) => this.mainKnownRedFor(project, card),
        green: (project, card) => this.mainGreenFor(project, card),
      },
      // Every red CI verdict the runner reads also reaches the circuit breakers (FIX-248).
      ciHealth: this.safety.countingVerdicts(this.ciHealth),
      // Read from the backend itself: nothing of it is cached.
      ...(d.backend.failedJobs ? { failedJobs: d.backend.failedJobs.bind(d.backend) } : {}),
      ...(d.lockfileExec ? { lockfileExec: d.lockfileExec } : {}),
    });
    this.cardIds = new CardIds(d.db);
    this.cardAliases = new CardAliases(d.db);
    this.sweeps = new SweepService({
      db: d.db,
      ledger: this.sweep,
      backend: this.backend,
      cardIds: this.cardIds,
      settings: () => d.settings.get().sweep,
      scope: () => d.settings.get().scope,
      judge: this.judge,
      now: this.now,
      problem: (e, where) => this.problem(e, where),
    });
    this.runner.sweeps = this.sweeps;
    this.rescue = new RescueService({
      cardIds: this.cardIds,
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
      merged: (project) => {
        // A rescue merged into boros is released at once (ADR 0042), and disproves the release running (HEART-110).
        if (project.slug === BOROS_SLUG) {
          this.releases?.strike("a rescue was merged");
          this.releases?.patchDue();
        }
        // A rescue fixes boros itself: it applies without waiting for the batch window (FIX-75).
        this.updater.merged(project, "a rescue was merged");
      },
      now: this.now,
    });
    this.adopt = new AdoptService({
      cardIds: this.cardIds,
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
      scope: () => d.settings.get().scope,
      defaultTokenBudget: () => d.settings.get().cards.defaultTokenBudget,
    });
    this.specGate = new SpecGate({
      check: specOnDefaultBranch,
      settled: () => this.tickSoon(),
      now: () => this.now().getTime(),
      problem: (e, where) => this.problem(e, where),
    });
    this.specDocs = new SpecDocsService({
      cardIds: this.cardIds,
      db: d.db,
      backend: this.backend,
      runner: this.runner,
      worktreesDir: d.paths.worktrees,
      cards: (p) => this.cards(p),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      mergeLock: (fn) => this.mergeLock(fn),
      merged: (project) => this.updater.merged(project),
      now: this.now,
      scope: () => d.settings.get().scope,
      defaultTokenBudget: () => d.settings.get().cards.defaultTokenBudget,
      problem: (e, where) => this.problem(e, where),
    });
    this.lessons = new LessonsService({
      db: d.db,
      store: lessons,
      backend: this.backend,
      cardIds: this.cardIds,
      runner: this.runner,
      worktreesDir: d.paths.worktrees,
      projects: () => this.projects.list(),
      cards: (p) => this.cards(p),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      cardStatus: (project, card) => this.cachedCard(project, card)?.status ?? null,
      scope: () => d.settings.get().scope,
      lessons: () => d.settings.get().lessons,
      defaultTokenBudget: () => d.settings.get().cards.defaultTokenBudget,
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
        this.specDocs.isActive() ||
        this.lessons.isBusy(),
      // A review round under way or a merge is never checkpointed (FIX-75, FIX-256): the restart waits for it.
      unsafe: () => this.restartBlockers().length > 0,
      blockers: () => this.restartBlockers(),
      // The drain waits only for the agent turns under way (HEART-118), never for cards to finish: between turns
      // they are checkpointed. A card waiting for the user runs no turn, so it never holds the update.
      turning: () => this.lessons.isBusy() || this.runner.turnsRunning().length > 0,
      // Through the gate's holders: the battery hold closes the same gate (boros#1555).
      parkTurns: (maxMs) => this.parkTurnsForUpdate(maxMs),
      checkpoint: () => this.checkpointRunning(),
      batchMs: () => d.settings.get().scheduler.updateBatchMinutes * 60_000,
      // The drain happens only before an update that replaces the session supervisor (ADR 0058).
      drainMs: () => d.settings.get().scheduler.updateDrainMinutes * 60_000,
      // An update that ends Head sessions waits for a Head turn under way, and holds new ones (boros#1717).
      headTurning: () => this.headTurnsUnderWay() > 0,
      holdHeads: (held) => this.holdHeadTurns(held),
      headWaitMs: () => d.settings.get().scheduler.updateHeadTurnMinutes * 60_000,
      replacesSupervisor: async (from, to) => {
        const supervisor = d.supervisor;
        // Without a supervisor the sessions run in this process: every restart ends them.
        if (!supervisor) return true;
        return replacesSupervisor(new Git(d.paths.repo), from, to, () => supervisor.protocol());
      },
      stopSupervisor: async () => {
        if (!d.supervisor) return;
        this.sessions.endSupervised();
        await d.supervisor.shutdown();
      },
      now: () => this.now().getTime(),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      kvGet: (k) => d.db.kvGet(k),
      kvSet: (k, v) => d.db.kvSet(k, v),
      restart: () => {
        this.recordStopped();
        process.exit(0);
      },
      // The heart runs releases from this checkout (ADR 0042); only this machine's own heart moves its agent there.
      releaseDir: d.paths.release,
      ...(resolve(d.paths.home) === resolve(processPaths().home)
        ? { service: heartService() ?? undefined }
        : {}),
      ...d.update,
    });
    const host = d.release?.host ?? (d.github ? githubReleaseHost(d.github) : null);
    // Behind the remote write gate: the global kill switch also stops a release already under way (HEART-36).
    const releaseHost = host ? gatedReleaseHost(host) : null;
    this.releases = releaseHost
      ? new ReleaseService({
          host: releaseHost,
          // boros's own repository: the checkout the heart runs from when it is one of its repos.
          target: () => {
            const project = this.projects.list().find((p) => p.slug === BOROS_SLUG);
            const repo =
              project?.repos.find((r) => resolve(r.path) === resolve(d.paths.repo)) ?? project?.repos[0];
            return project && repo ? { project: project.slug, path: repo.path, github: repo.github } : null;
          },
          worktreesDir: d.paths.worktrees,
          dailyAt: () => d.settings.get().release.dailyAt,
          stableAfterHours: () => d.settings.get().release.stableAfterHours,
          patchBatchMs: () => d.settings.get().release.patchBatchMinutes * 60_000,
          stepTimeoutMinutes: () => d.settings.get().release.stepTimeoutMinutes,
          running: () => this.runningRelease(),
          blocked: () => blockedReleases(d.paths.home),
          bootFailed: (tag) => failedBoots(d.paths.home).includes(tag),
          mainRed: () => this.mainHealth.incidents().some((i) => i.project === BOROS_SLUG),
          record: (event) => this.recordRelease(event),
          kvGet: (k) => d.db.kvGet(k),
          kvSet: (k, v) => d.db.kvSet(k, v),
          notify: (e, t, b, u) => this.notify(e, t, b, u),
          problem: (e, where) => this.problem(e, where),
          mergeLock: (fn) => this.mergeLock(fn),
          now: this.now,
          ...(d.checksPollMs !== undefined ? { checksPollMs: d.checksPollMs } : {}),
          ...(d.release?.checksTimeoutMs !== undefined ? { checksTimeoutMs: d.release.checksTimeoutMs } : {}),
          ...(d.release?.retryMs !== undefined ? { retryMs: d.release.retryMs } : {}),
        })
      : null;
    // The stuck-update alert names a release step running too long (FIX-246).
    const releases = this.releases;
    if (releases) this.updater.watchReleases(() => releases.stepNote());
    this.status = new StatusBoard({
      db: d.db,
      sessions: this.sessions,
      runner: this.runner,
      statusDir: d.paths.status,
      worktreesDir: d.paths.worktrees,
      chats: (project) =>
        this.sessions.chats.open(project).map((c) => ({
          id: c.sessionId,
          kind: c.info.kind,
          cardId: c.info.cardId,
          title: this.sessions.get(c.sessionId)?.title ?? "",
        })),
      machine: () => this.machineStatus(),
      queue: (project) => this.queueStatusLines(project),
      promptSizes: (project) => prefixLines(this.sessions.promptSizes.byRole(7, project)),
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
    // What the boot left to say about releases, once the heart is built.
    void Promise.resolve().then(() => this.releaseNotices());
    // Each module's own wiring (HEART-176), once every field above is set.
    initHeartModules(this);
  }

  now = (): Date => (this.d.now ?? (() => new Date()))();

  static scopeLabel(scope: string, repo: string): string {
    const s = parseScope(scope, repo);
    return `${s.repo}:${s.glob}`;
  }
}
