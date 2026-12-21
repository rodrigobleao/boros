import { z } from "zod";
import { CARD_REF } from "./card-ref";
import {
  Acceptance,
  AttemptState,
  BacklogLane,
  Card,
  CardPriority,
  CardRank,
  type CardStatus,
  DigestItem,
  ModelOverride,
  Project,
  WriteScope,
} from "./domain";
import type { LoggedEvent } from "./events";
import { ReviewState } from "./review";
import {
  Effort,
  type EventName,
  type NotificationLevel,
  Risk,
  Role,
  RuntimeId,
  type SelfConsumptionMode,
  Tier,
} from "./settings";
import type { Watch } from "./watches";

export * from "./watches";

export const COMMANDS = [
  "bite",
  "eat",
  "shed",
  "evolve",
  "strike",
  "milk",
  "rattle",
  "bask",
  "hatch",
  "coil",
] as const;
export const Command = z.enum(COMMANDS);
export type Command = z.infer<typeof Command>;

/**
 * What a bite did (FIX-69): `started` the card; `refused` it, with what to do first; or `deferred` it, with why it
 * waits and, when known, what it waits for (`startsWhen`) or the time it should start (`startsAt`). A deferred card
 * joins the heart's start queue and starts by itself once it can, even across a restart.
 */
export const BITE_OUTCOMES = ["started", "refused", "deferred"] as const;
export const BiteOutcome = z.enum(BITE_OUTCOMES);
export type BiteOutcome = z.infer<typeof BiteOutcome>;
export const BiteAnswer = z.object({
  outcome: BiteOutcome,
  /** The card bitten or picked; null when the bite named no card and none could be picked. */
  card: z.string().nullable(),
  /** The heart's reply, as `reply` carries it. */
  text: z.string(),
  startsWhen: z.string().nullable(),
  startsAt: z.string().nullable(),
});
export type BiteAnswer = z.infer<typeof BiteAnswer>;

/** The heart's answer to a command: its reply, and for a bite what it did. */
export const CommandReply = z.object({ reply: z.string(), bite: BiteAnswer.optional() });
export type CommandReply = z.infer<typeof CommandReply>;

/** The commands a head may run, or offer to run, when the user asks for one in words. */
export const HEAD_COMMANDS = ["eat", "bite", "bask", "resume", "lick_all"] as const;
export const HeadCommand = z.enum(HEAD_COMMANDS);
export type HeadCommand = z.infer<typeof HeadCommand>;

/** The head action behind such a command. With `offer` nothing runs until the user taps the run button. */
export const RunCommandAction = z
  .strictObject({
    action: z.literal("run_command"),
    command: HeadCommand,
    /** `bite` only: the card to run, instead of the next ready one. */
    card: Card.shape.id.optional(),
    /** `lick_all` only: the backlog lane, near-term when absent. */
    lane: BacklogLane.optional(),
    offer: z.boolean().default(false),
  })
  .refine((a) => a.card === undefined || a.command === "bite", {
    message: "only bite takes a card",
    path: ["card"],
  })
  .refine((a) => a.lane === undefined || a.command === "lick_all", {
    message: "only lick_all takes a lane",
    path: ["lane"],
  });
export type RunCommandAction = z.infer<typeof RunCommandAction>;

/** The command as the user would type it. */
export function commandLine({ command, card, lane }: RunCommandAction): string {
  return [command === "lick_all" ? "lick all" : command, card, lane].filter(Boolean).join(" ");
}

const OperatorProject = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "a project slug")
  .optional();
const OperatorCard = z.string().trim().regex(CARD_REF, "#12, repo#12 or an old AREA-N id");
const OperatorReason = z.string().trim().min(1).max(2_000);

/**
 * Operator actions (ADR 0043, HEART-77): what a head, the operator, the CLI and the UI may do to run boros, on one
 * audited command path. Each runs at once, is written to the undo log with its reason and shows in the digest.
 * `project` defaults to the chat's own project; a project's chat may only name its own.
 */
export const OPERATOR_ACTION_SCHEMAS = [
  /** Start the project's eat: Ready cards start as agents and quota allow (`boros eat`). */
  z.strictObject({ action: z.literal("eat"), project: OperatorProject, reason: OperatorReason }),
  /** Start one Ready card now (`boros bite <card>`); it is refused, or deferred, for the same reasons. */
  z.strictObject({
    action: z.literal("bite"),
    project: OperatorProject,
    card: OperatorCard,
    reason: OperatorReason,
  }),
  /** Pause the project's eat: running cards finish, no new card starts (`boros bask`). */
  z.strictObject({ action: z.literal("bask"), project: OperatorProject, reason: OperatorReason }),
  /** End the project's quota pauses now (`boros resume`): they pause again by themselves if the quota is used up. */
  z.strictObject({ action: z.literal("resume_quota"), project: OperatorProject, reason: OperatorReason }),
  /** Hold the project's lick all: no new interview chat opens; open interviews continue. */
  z.strictObject({
    action: z.literal("pause_interviews"),
    project: OperatorProject,
    reason: OperatorReason,
  }),
  /** Let a paused lick all open interviews again. */
  z.strictObject({
    action: z.literal("resume_interviews"),
    project: OperatorProject,
    reason: OperatorReason,
  }),
  /** Take one entry out of lick all's turn: its slot is freed, its chat archived and it is marked skipped. */
  z.strictObject({
    action: z.literal("skip_interview"),
    project: OperatorProject,
    card: OperatorCard,
    reason: OperatorReason,
  }),
  /** Put a skipped or failed (gave up) entry back at the end of lick all's queue. */
  z.strictObject({
    action: z.literal("requeue_interview"),
    project: OperatorProject,
    card: OperatorCard,
    reason: OperatorReason,
  }),
] as const;

export const OperatorAction = z.discriminatedUnion("action", OPERATOR_ACTION_SCHEMAS);
export type OperatorAction = z.infer<typeof OperatorAction>;
export const OPERATOR_ACTIONS = OPERATOR_ACTION_SCHEMAS.map((s) => s.shape.action.value);

/** Whether a head action is an operator action. */
export function isOperatorAction(action: { action: string }): action is OperatorAction {
  return (OPERATOR_ACTIONS as readonly string[]).includes(action.action);
}

/**
 * What an operator action did: `ok` with the changes, in words, and the undo entry that records them (null when it
 * changed nothing); or refused with the reason, and nothing changed.
 */
export const OperatorResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), changes: z.string(), undo: z.string().nullable() }),
  z.object({ ok: z.literal(false), refused: z.string() }),
]);
export type OperatorResult = z.infer<typeof OperatorResult>;

/** A settings value's dotted path, as the Settings page and `changelog.jsonl` name it (`scheduler.maxAgents`). */
const SettingPath = z
  .string()
  .trim()
  .regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z0-9_-]+)+$/, "a dotted settings path such as scheduler.maxAgents");

/**
 * Heart actions (HEART-157): what a head or the operator may do to the heart itself, without Face ID. Each one is
 * refused with its reason when a precondition fails (and then changes nothing), and is written to the undo log with
 * its reason (listed without undo: a restart, an update and a doctor run cannot be taken back, and a setting is set
 * back with another set_setting). The digest shows them under boros's own project.
 */
export const HEART_ACTION_SCHEMAS = [
  /**
   * Restart the heart through its service controller (launchd): running sessions are reattached, the result is
   * posted to the chat that asked. Refused within `operator.restartMinIntervalMinutes` of the last one.
   */
  z.strictObject({ action: z.literal("restart_heart"), reason: OperatorReason }),
  /** Move the heart to the newest release now, through the self-updater; the result says which release, or why not. */
  z.strictObject({ action: z.literal("update_heart"), reason: OperatorReason }),
  /** Run `boros doctor` and the runtimes' isolation test (`--isolation`); their findings come back as the result. */
  z.strictObject({ action: z.literal("run_doctor"), reason: OperatorReason }),
  /** Change one settings value, validated like a change in Settings; the result says whether it needs a restart. */
  z.strictObject({
    action: z.literal("set_setting"),
    path: SettingPath,
    /** The new value, as JSON: a number, a string, a boolean, a list or an object. */
    value: z.unknown(),
    reason: OperatorReason,
  }),
] as const;

export const HeartAction = z.discriminatedUnion("action", HEART_ACTION_SCHEMAS);
export type HeartAction = z.infer<typeof HeartAction>;
export const HEART_ACTIONS = HEART_ACTION_SCHEMAS.map((s) => s.shape.action.value);

/** Whether a head action is a heart action. */
export function isHeartAction(action: { action: string }): action is HeartAction {
  return (HEART_ACTIONS as readonly string[]).includes(action.action);
}

/** What update_heart did: moved to `release` (restarting), found it already running, waits for work, or failed. */
export const HeartUpdateResult = z.object({
  outcome: z.enum(["restarting", "current", "waiting", "failed"]),
  /** The version the heart restarts on (`restarting`), or the one it keeps running when known. */
  release: z.string().nullable(),
  /** Why it did not move, in words; null when it restarts. */
  why: z.string().nullable(),
});
export type HeartUpdateResult = z.infer<typeof HeartUpdateResult>;

/** One finding of `boros doctor`. */
export const DoctorFinding = z.object({ status: z.enum(["ok", "warn", "fail"]), text: z.string() });
export type DoctorFinding = z.infer<typeof DoctorFinding>;

/** What run_doctor found: doctor's checks, each runtime's isolation test, and how many problems (fails) in all. */
export const DoctorResult = z.object({
  checks: z.array(DoctorFinding),
  isolation: z.array(
    z.object({ runtime: z.string(), passed: z.boolean(), reasons: z.array(z.string()), log: z.string() }),
  ),
  problems: z.number().int().min(0),
});
export type DoctorResult = z.infer<typeof DoctorResult>;

/** What set_setting changed: the value before and after, and whether it applies only after a restart. */
export const SettingResult = z.object({
  path: z.string(),
  from: z.unknown(),
  to: z.unknown(),
  needsRestart: z.boolean(),
});
export type SettingResult = z.infer<typeof SettingResult>;

export const SESSION_KINDS = ["head", "global", "fang", "chew", "rescue", "research", "judge"] as const;
export const SessionKind = z.enum(SESSION_KINDS);
export type SessionKind = z.infer<typeof SessionKind>;

export const SESSION_STATES = ["running", "waiting_user", "basked", "ended"] as const;
export const SessionState = z.enum(SESSION_STATES);
export type SessionState = z.infer<typeof SessionState>;

const Line = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\r\n]*$/, "must be a single line");

const QuestionId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "use letters, digits, '-' or '_' (at most 64)");

/** Position of an option in its question's list, starting at 0. */
const OptionIndex = z.number().int().min(0);

export const QuestionOption = z.strictObject({
  label: Line,
  detail: z.string().trim().min(1).max(2_000).optional(),
});
export type QuestionOption = z.infer<typeof QuestionOption>;

export const InterviewQuestion = z.strictObject({
  id: QuestionId,
  text: z.string().trim().min(1).max(2_000),
  options: z.array(QuestionOption).min(2).max(4),
  recommended: OptionIndex,
  /** Why the recommended option. */
  reason: Line,
});
export type InterviewQuestion = z.infer<typeof InterviewQuestion>;

const groupShape = { title: Line, questions: z.array(InterviewQuestion).min(1).max(10) };

export const QuestionGroup = z.strictObject(groupShape);
export type QuestionGroup = z.infer<typeof QuestionGroup>;

/** A group as an AI writes it. `combinations` is no longer part of it and is dropped unread (ADR 0024). */
const EmittedGroup = z
  .strictObject({ ...groupShape, combinations: z.unknown().optional() })
  .transform(({ combinations: _ignored, ...group }): QuestionGroup => group);

/** The content of a ```boros-questions block (ADR 0021). */
export const InterviewQuestions = z
  .strictObject({ groups: z.array(EmittedGroup).min(1) })
  .superRefine(({ groups }, ctx) => {
    const seen = new Set<string>();
    groups.forEach((group, g) => {
      group.questions.forEach((q, i) => {
        const path = ["groups", g, "questions", i];
        if (seen.has(q.id))
          ctx.addIssue({
            code: "custom",
            path: [...path, "id"],
            message: `question id "${q.id}" is repeated`,
          });
        seen.add(q.id);
        if (q.recommended >= q.options.length)
          ctx.addIssue({
            code: "custom",
            path: [...path, "recommended"],
            message: `question "${q.id}" has no option ${q.recommended}`,
          });
      });
    });
  });
export type InterviewQuestions = z.infer<typeof InterviewQuestions>;

export const ChatMessage = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(["user", "assistant", "system", "tool"]),
  text: z.string(),
  at: z.string(),
  /** Parsed by the heart from a head message's ```boros-questions block; never stored (ADR 0021). */
  questions: z.array(QuestionGroup).optional(),
  /** The analysis report this message carries (HEART-83): a backlog review the user may apply finding by finding. */
  review: z.lazy(() => ReviewState).optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/**
 * Who answers a head chat's boros-questions: the user (manual, every chat the user starts) or the judge
 * (autonomous), which answers each one and stores it as a provisional decision.
 */
export const CHAT_MODES = ["manual", "autonomous"] as const;
export const ChatMode = z.enum(CHAT_MODES);
export type ChatMode = z.infer<typeof ChatMode>;

export const SetChatModeRequest = z.strictObject({ mode: ChatMode });
export type SetChatModeRequest = z.infer<typeof SetChatModeRequest>;

/**
 * `lick all` (ADR 0030): a queue of backlog interviews, a few card chats at a time. `queued` waits for a slot,
 * `open` holds one, `waiting` waits for a question only the user can answer (its chat stays open, its slot is free).
 */
export const INTERVIEW_STATES = ["queued", "open", "waiting"] as const;
export const InterviewState = z.enum(INTERVIEW_STATES);
export type InterviewState = z.infer<typeof InterviewState>;

export const InterviewEntry = z.object({
  card: z.string(),
  title: z.string(),
  state: InterviewState,
  /** Times the user skipped it: a second skip takes it out of the queue. */
  skips: z.number().int().min(0),
  /** The card chat of an open or waiting interview. */
  sessionId: z.string().nullable(),
});
export type InterviewEntry = z.infer<typeof InterviewEntry>;

export const InterviewQueueView = z.object({
  project: z.string(),
  lane: BacklogLane,
  /** Who answers the interviews' questions; each interview may be switched on its own in its chat. */
  mode: ChatMode,
  /**
   * `stopping`: `lick stop` was sent, no new interview opens and the queue ends with the open ones. `paused`
   * (pause_interviews, HEART-77): no new interview opens until resume_interviews; open ones continue.
   */
  state: z.enum(["running", "stopping", "paused"]),
  /** Cards skipped by skip_interview (HEART-77): out of the queue's turn until requeue_interview. */
  skipped: z.array(z.string()).optional(),
  maxParallel: z.number().int().min(1),
  /** Why no new interview opens now, if something holds them (the session window). */
  held: z.string().nullable(),
  /** Open and waiting interviews first, then the queue in order. */
  entries: z.array(InterviewEntry),
  startedAt: z.string(),
});
export type InterviewQueueView = z.infer<typeof InterviewQueueView>;

/** POST /api/projects/:slug/interviews: start `lick all` over a lane of the backlog. */
export const StartInterviewsRequest = z.strictObject({ lane: BacklogLane.optional() });
export type StartInterviewsRequest = z.infer<typeof StartInterviewsRequest>;

/**
 * A project's head chats (ADR 0027): its Boros Head (the one project-wide events go to), chats about one card, and
 * free chats opened with "+". Every one has its own history, mode and model.
 */
export const HEAD_CHAT_KINDS = ["boros", "card", "free"] as const;
export const HeadChatKind = z.enum(HEAD_CHAT_KINDS);
export type HeadChatKind = z.infer<typeof HeadChatKind>;

/** Where a chat's title came from: only a "default" one is replaced by the first message; a user's never is. */
export const CHAT_TITLE_SOURCES = ["default", "auto", "card", "user"] as const;
export const ChatTitleSource = z.enum(CHAT_TITLE_SOURCES);
export type ChatTitleSource = z.infer<typeof ChatTitleSource>;

export const HeadChatInfo = z.object({
  kind: HeadChatKind,
  /** The card a card chat is about. */
  cardId: z.string().nullable(),
  titleSource: ChatTitleSource,
  /** Set once the chat left the sidebar; it stays readable in History. */
  archivedAt: z.string().nullable(),
});
export type HeadChatInfo = z.infer<typeof HeadChatInfo>;

export const DEFAULT_CHAT_TITLE = "New chat";

/** POST /api/projects/:slug/chats */
export const CreateChatRequest = z.strictObject({ title: z.string().trim().min(1).max(120).optional() });
export type CreateChatRequest = z.infer<typeof CreateChatRequest>;

/** POST /api/chats/:id/rename */
export const RenameChatRequest = z.strictObject({ title: z.string().trim().min(1).max(120) });
export type RenameChatRequest = z.infer<typeof RenameChatRequest>;

export const SessionInfo = z.object({
  id: z.string(),
  project: z.string().nullable(),
  kind: SessionKind,
  state: SessionState,
  title: z.string(),
  cardId: z.string().nullable(),
  runtime: RuntimeId,
  tier: Tier,
  role: Role,
  costUsd: z.number(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  /** A project's head chat only: who answers its questions. */
  chatMode: ChatMode.optional(),
  /** A project's head chat only: what kind of chat it is and whether it is still open. */
  chat: HeadChatInfo.optional(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

/**
 * GET /api/projects/:slug/attempts: what the agent attempt of each card that has one is doing now, as the session
 * supervision sees it (HEART-124). One entry per card: the session that speaks for the card (see cardAttempts).
 */
export const CardAttempt = z.object({
  cardId: z.string(),
  state: AttemptState,
  /** The session the state is read from, and its kind (the fang, a reviewer, the judge, a rescue, the interview). */
  sessionId: z.string(),
  kind: SessionKind,
});
export type CardAttempt = z.infer<typeof CardAttempt>;
export const CardAttempts = z.array(CardAttempt);
export type CardAttempts = z.infer<typeof CardAttempts>;

/**
 * What a project asks of the user, most urgent first: a card waits for the user's answer or approval, a card is
 * blocked, a fang is running, or none of these.
 */
export const PROJECT_STATUSES = ["needs_you", "blocked", "running", "idle"] as const;
export const ProjectStatus = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

/** A registered project as GET /api/state lists it. */
export const ProjectInfo = Project.extend({ status: ProjectStatus });
export type ProjectInfo = z.infer<typeof ProjectInfo>;

/**
 * GET /api/migrations lists these: a project's cards moving off boros labels to GitHub native fields, in the
 * background (FIX-48). Finished migrations are not listed.
 */
export const CardMigration = z.object({
  project: z.string(),
  total: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  /** Cards that could not be moved yet, and why; boros retries them. */
  failures: z.array(z.object({ card: z.string(), error: z.string() })),
  /** When the next run is due; null while one runs or is about to. */
  retryAt: z.string().nullable(),
});
export type CardMigration = z.infer<typeof CardMigration>;

/** POST /api/projects/:slug/cards/:id/chat: the card's open chat, or the new one the heart started. */
export const OpenCardChatResponse = z.object({ session: SessionInfo, created: z.boolean() });
export type OpenCardChatResponse = z.infer<typeof OpenCardChatResponse>;

/**
 * One quota window of a runtime, in a vendor-neutral shape: Claude's 5-hour and weekly limits, Codex's primary
 * and secondary limits, or any other runtime's, as long as the runtime reports them.
 */
export const UsageWindow = z.object({
  /** Percent used (0..100), from the runtime's fraction; null when unknown or the reading expired. */
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  /** Length of the window, when the runtime says it (e.g. 300 for a 5-hour window). */
  minutes: z.number().nullable(),
  /** When the window was last read; null when never. */
  readAt: z.string().nullable().optional(),
  /** Where the last reading came from (e.g. `rate_limit_event`, `refusal`, `rate_limits`). */
  source: z.string().nullable().optional(),
  /**
   * Set when the last reading expired (its reset time passed, or it is older than the window) and none came since:
   * the use is unknown since then.
   */
  unknownSince: z.string().nullable().optional(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;
export const UsageSnapshot = z.object({
  runtime: RuntimeId,
  /** The short rolling window Feast plans around. */
  session: UsageWindow,
  weekly: UsageWindow,
  source: z.enum(["runtime", "estimate", "unknown"]),
  at: z.string(),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshot>;

/**
 * One window's use and when boros forecasts it runs out. Everything unknown is null, never zero. Use outside boros is
 * visible only through the provider's percentages: the forecast from boros's own cost cannot see it.
 */
export const UsageForecast = z.object({
  runtime: RuntimeId,
  window: z.enum(["session", "weekly"]),
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  /** When the window is forecast to be used up at the last hour's burn; null when unknown or nothing burns. */
  exhaustsAt: z.string().nullable(),
  confidence: z.enum(["low", "medium", "high"]).nullable(),
  /** What the forecast rests on: the learned capacity, or the provider's percentage over the last hour. */
  basis: z.enum(["capacity", "provider"]).nullable(),
  /** The learned capacity, API-equivalent USD; null before the first sample. */
  capacityUsd: z.number().nullable(),
  samples: z.number(),
});
export type UsageForecast = z.infer<typeof UsageForecast>;
export const USAGE_FORECAST_NOTE =
  "Use outside boros is visible only through the provider's percentages, not through the cost boros recorded.";

/** The periods the usage screen reads (GET /api/usage?range=). */
export const USAGE_RANGES = ["24h", "7d", "30d"] as const;
export const UsageRange = z.enum(USAGE_RANGES);
export type UsageRange = z.infer<typeof UsageRange>;
export const DEFAULT_USAGE_RANGE: UsageRange = "7d";

/** API-equivalent cost in USD; null when any call it covers has no known price: never a partial sum, never zero. */
const UsageCost = z.number().nullable();

/** What merged cards cost, for one group (a project, a model or a phase): per merged card and in total. */
export const UsageCostGroup = z.object({
  key: z.string(),
  /** Merged cards of the period the group covers. */
  cards: z.number(),
  totalUsd: UsageCost,
  perCardUsd: UsageCost,
});
export type UsageCostGroup = z.infer<typeof UsageCostGroup>;

export const UsageQuotaUtilization = z.object({
  runtime: RuntimeId,
  window: z.enum(["session", "weekly"]),
  /** Windows of the period that reached their reset, and that boros has a reading of. */
  windows: z.number(),
  /** Mean share of those windows used before they reset, in percent; null without a reading. */
  usedPct: z.number().nullable(),
  /** The rest, which expired unused, in percent. */
  expiredUnusedPct: z.number().nullable(),
});
export type UsageQuotaUtilization = z.infer<typeof UsageQuotaUtilization>;

/** How long one card worked and waited in a period (from its timeline phases, clipped to the period). */
export const UsageCardTime = z.object({
  project: z.string(),
  card: z.string(),
  /** The card's type; "unknown" when the cache no longer holds the card. */
  type: z.string(),
  workingMs: z.number(),
  waitingMs: z.number(),
  totalMs: z.number(),
  /** Waiting time over total time; null when the card has no time in the period. */
  waitingShare: z.number().nullable(),
  /** A phase of the card is still open: it counts up to now. */
  running: z.boolean(),
});
export type UsageCardTime = z.infer<typeof UsageCardTime>;

/** The median duration of one phase (a card status) for one card type, over the phases that finished in the period. */
export const UsagePhaseMedian = z.object({
  type: z.string(),
  phase: z.string(),
  /** Null without a finished sample: never zero. */
  medianMs: z.number().nullable(),
  /** Finished phases the median rests on. */
  n: z.number(),
  /** How many of those were rebuilt best effort (backfilled), not read from events. */
  backfilled: z.number(),
});
export type UsagePhaseMedian = z.infer<typeof UsagePhaseMedian>;

/** GET /api/usage: the usage ledger and the quota readings over a period. Everything unknown is null, never zero. */
export const UsageMetrics = z.object({
  range: UsageRange,
  since: z.string(),
  until: z.string(),
  /** Per runtime and window: used %, resetsAt, forecast exhaustion time and its confidence. */
  quota: z.array(UsageForecast),
  utilization: z.array(UsageQuotaUtilization),
  /** API-equivalent cost per UTC day that has a call. */
  costPerDay: z.array(z.object({ day: z.string(), costUsd: UsageCost, calls: z.number() })),
  mergedCards: z.number(),
  costPerCard: z.object({
    overall: UsageCostGroup,
    byProject: z.array(UsageCostGroup),
    byModel: z.array(UsageCostGroup),
    byPhase: z.array(UsageCostGroup),
  }),
  waste: z.object({
    cancelledUsd: UsageCost,
    failedAttemptsUsd: UsageCost,
    totalUsd: UsageCost,
  }),
  /** Review, fix and retry cost over the implement cost of first attempts; null when that is zero or unknown. */
  reworkRatio: z.number().nullable(),
  /** Cache-read input tokens over all input tokens; null without input. */
  cacheHitRatio: z.number().nullable(),
  throughput: z.object({ merged: z.number(), perDay: z.number() }),
  leadTime: z.object({ medianMs: z.number().nullable(), samples: z.number() }),
  /** Cards with a phase in the period, longest total time first. */
  cardTime: z.array(UsageCardTime),
  /** Median time per phase and card type. */
  phaseMedians: z.array(UsagePhaseMedian),
});
export type UsageMetrics = z.infer<typeof UsageMetrics>;

/** GET /api/usage/cards/:project/:card: what a card actually cost so far, per phase. Never an estimate or a budget. */
export const CardCost = z.object({
  project: z.string(),
  card: z.string(),
  phases: z.array(
    z.object({
      phase: z.string(),
      /** Null when the cost of any call of the phase is unknown. */
      costUsd: z.number().nullable(),
      calls: z.number(),
      unknownCostCalls: z.number(),
    }),
  ),
});
export type CardCost = z.infer<typeof CardCost>;

/** Headings that structure a card's issue body: inside a description they would rewrite other sections. */
const ISSUE_HEADINGS = ["## Description", "## Acceptance criteria"];

/**
 * What the user may edit on a card (POST /api/cards/:project/:id/edit). Which of these a card accepts depends on its
 * status, checked by the heart: `lane` only in the backlog, `tokenBudget` only in Ready, `priority` and `rank` (null
 * removes it) in both. `priorityCritical` is the old flag, still read in Ready until a sweep removes it: send
 * `priority` instead.
 */
export const EditCardRequest = z
  .strictObject({
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n]*$/, "must be a single line")
      .optional(),
    description: z
      .string()
      .trim()
      .min(1)
      .max(8_000)
      .refine((d) => !ISSUE_HEADINGS.some((h) => d.includes(h)), {
        message: `must not contain the headings ${ISSUE_HEADINGS.join(" or ")}`,
      })
      .optional(),
    lane: BacklogLane.optional(),
    tokenBudget: Card.shape.tokenBudget.optional(),
    priority: CardPriority.optional(),
    rank: CardRank.optional(),
    /** @deprecated send `priority`. */
    priorityCritical: z.boolean().optional(),
  })
  .refine((r) => Object.values(r).some((v) => v !== undefined), "give at least one field to edit")
  .refine(
    (r) => r.priority === undefined || r.priorityCritical === undefined,
    "give priority or priorityCritical, not both",
  );
export type EditCardRequest = z.infer<typeof EditCardRequest>;

/** The card of cancel_card, retry_card and update_card, as the head may write it; the heart resolves it. */
export const CardRefInput = z.string().trim().regex(CARD_REF, "#12, repo#12 or an old AREA-N id");

/** Why a blocked card is retried (head action and endpoint). */
export const RetryReason = z.string().min(1).max(2_000);
/** Where retry_card runs from: the existing branch, or a new one from scratch. */
export const RetryFrom = z.enum(["branch", "scratch"]).optional();
/** What the fang must do differently this time (HEART-156): its retry brief carries it next to the reason. */
export const RetryInstruction = z.string().trim().min(1).max(4_000).optional();

/** A card's version as update_card sets it (HEART-156): one word, such as `v0.4`, the milestone of its issue. */
export const CardVersion = z.string().trim().min(1).max(64).regex(/^\S+$/, "one word, such as v0.4");

/** The cards of set_priority: each a card's own id (the heart does not resolve it), at most once. */
export const SetPriorityCards = z
  .array(z.object({ card: Card.shape.id, priority: CardPriority, rank: CardRank.optional() }))
  .min(1)
  .max(50)
  .refine((cards) => new Set(cards.map((c) => c.card)).size === cards.length, "each card at most once");

/**
 * What update_card may change: title, description (replaced, or added to with descriptionAppend), criteria, dependencies, contracts, scope, budget, priority and a
 * backlog card's lane, so a wrong field is fixed on the same card and issue, never by cancelling and recreating it.
 * Never the risk, repo or type. Which of these a card takes depends on its status, checked by the heart.
 */
export const CardChanges = z
  .strictObject({
    // The same rules as the user's own edits: one line, and no heading that would split the issue body.
    title: EditCardRequest.shape.title,
    description: EditCardRequest.shape.description,
    // Added after the current description, which the head need not know (FIX-93).
    descriptionAppend: EditCardRequest.shape.description,
    acceptance: Acceptance.optional(),
    dependsOn: Card.shape.dependsOn.optional(),
    consumes: Card.shape.consumes.optional(),
    produces: Card.shape.produces.optional(),
    writeScope: WriteScope.optional(),
    tokenBudget: Card.shape.tokenBudget.optional(),
    priority: EditCardRequest.shape.priority,
    rank: EditCardRequest.shape.rank,
    /** @deprecated give `priority`. */
    priorityCritical: EditCardRequest.shape.priorityCritical,
    lane: EditCardRequest.shape.lane,
    /** The card's version, its issue's milestone (HEART-156): which release it belongs to. */
    version: CardVersion.optional(),
    /** The model the card's fang runs on (UI-52): a pin, or null to remove it. Given alone, on a backlog or Ready card. */
    modelOverride: ModelOverride.nullable().optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "give at least one change")
  .refine(
    (c) => c.modelOverride === undefined || Object.keys(c).length === 1,
    "give modelOverride alone, without other changes",
  )
  .refine(
    (c) => c.description === undefined || c.descriptionAppend === undefined,
    "give description or descriptionAppend, not both",
  )
  .refine(
    (c) => c.priority === undefined || c.priorityCritical === undefined,
    "give priority or priorityCritical, not both",
  );
export type CardChanges = z.infer<typeof CardChanges>;

/** One AI (a runtime) in the model catalogue the heart serves (UI-51): its models, and the efforts it takes. */
export const ModelCatalogueAi = z.object({
  runtime: RuntimeId,
  models: z.array(z.object({ id: z.string(), label: z.string() })),
  /** The effort levels a card may pin on this AI; empty when it takes none. */
  efforts: z.array(Effort),
});
export type ModelCatalogueAi = z.infer<typeof ModelCatalogueAi>;

/** `GET /api/models`: every enabled AI with its models, grouped by AI. */
export const ModelCatalogueResponse = z.object({ ais: z.array(ModelCatalogueAi) });
export type ModelCatalogueResponse = z.infer<typeof ModelCatalogueResponse>;

/** `GET /api/cards/:project/:id/model`: the entry in use for a card, or `default` when it has no override. */
export const CardModelResponse = z.object({
  inUse: z.union([z.literal("default"), ModelOverride]),
});
export type CardModelResponse = z.infer<typeof CardModelResponse>;

/**
 * One catalogue model's API-equivalent cost per 1k tokens (UI-45): the vendor-neutral stand-in for how fast it uses a
 * plan's quota windows, whatever the plan's limits are.
 */
export const ModelQuotaRate = z.object({
  runtime: RuntimeId,
  model: z.string(),
  /** Measured from the usage ledger (`llm_calls`) over the response's `days`; null without a priced call of it. */
  ledgerUsdPer1k: z.number().nonnegative().nullable(),
  /** From the price table's list prices for a typical token mix; null when the table does not list the model. */
  estimateUsdPer1k: z.number().nonnegative().nullable(),
});
export type ModelQuotaRate = z.infer<typeof ModelQuotaRate>;

/** `GET /api/cards/:project/:id/model/costs`: each catalogue model's rate, and the card's default to compare with. */
export const CardModelCostsResponse = z.object({
  /** The catalogue model the card runs on without an override (the matrix's fang pick for its risk); null if none. */
  reference: z.object({ runtime: RuntimeId, model: z.string() }).nullable(),
  /** How many days of the ledger the measured rates cover. */
  days: z.number().int().positive(),
  models: z.array(ModelQuotaRate),
});
export type CardModelCostsResponse = z.infer<typeof CardModelCostsResponse>;

/** `PUT /api/cards/:project/:id/model`: pin a model for the card (`DELETE` removes the pin). */
export const SetModelOverrideRequest = ModelOverride;
export type SetModelOverrideRequest = z.infer<typeof SetModelOverrideRequest>;

/** Client -> heart */
export const ClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.send"), sessionId: z.string(), text: z.string().min(1) }),
  z.object({
    type: z.literal("command"),
    project: z.string().nullable(),
    command: Command,
    arg: z.string().optional(),
  }),
  z.object({ type: z.literal("session.interrupt"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.switch_model"),
    sessionId: z.string(),
    runtime: RuntimeId,
    tier: Tier,
  }),
  z.object({ type: z.literal("subscribe"), project: z.string().nullable() }),
  /** Stream a project's logged events past `after`, then each new one; asking again replaces the stream. */
  z.object({
    type: z.literal("events.subscribe"),
    project: z.string().min(1),
    after: z.number().int().min(0),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Heart -> client */
export type ServerMessage =
  | { type: "chat.message"; message: ChatMessage }
  | { type: "chat.delta"; sessionId: string; messageId: string; text: string }
  | { type: "session.updated"; session: SessionInfo }
  | { type: "card.updated"; project: string; cardId: string; status: CardStatus }
  /** The list of actions waiting for the user changed: fetch the state again. */
  | { type: "actions.updated" }
  /** The project's decision ledger changed (ADR 0025): fetch its decisions again. */
  | { type: "decisions.updated"; project: string }
  /** The project's digest or undo log changed (ADR 0026): fetch its digest again. */
  | { type: "digest.updated"; project: string }
  /** The heart narrated an event of the project (boros#314): fetch its narrations again. */
  | { type: "narration.added"; project: string; id: number }
  /** The project's `lick all` queue changed (ADR 0030): fetch it again. */
  | { type: "interviews.updated"; project: string }
  /** A chat's review changed (findings applied or skipped): fetch it again. */
  | { type: "review.updated"; sessionId: string; project: string }
  | { type: "usage.updated"; usage: UsageSnapshot }
  | { type: "feast.updated"; feast: FeastState }
  /** boros went offline or came back (FIX-77). */
  | { type: "connectivity.updated"; connectivity: ConnectivityState }
  /** Events of a followed project (`events.subscribe`), oldest first; `next` is where a new stream resumes. */
  | { type: "events"; project: string; events: LoggedEvent[]; next: number }
  | {
      type: "notification";
      event: EventName;
      level: NotificationLevel;
      title: string;
      body: string;
      url?: string;
    }
  /** A project's watches and goals changed (boros#797): `watches` is every watch not yet cleared, replacing the list. */
  | { type: "watches.updated"; project: string; watches: Watch[] }
  | { type: "error"; message: string };

/** Whether boros reaches the internet (FIX-77): offline, running cards are held and nothing new starts. */
export interface ConnectivityState {
  /** When boros went offline (ISO); null while online. */
  offlineSince: string | null;
  /** The same moment as the heart's local HH:MM, for status lines. */
  offlineSinceClock: string | null;
  /** Cards held until the connection returns. */
  heldCards: number;
  /** GitHub writes waiting to be applied in order. */
  queuedWrites: number;
}

export interface FeastProject {
  project: string;
  share: number;
  actualShare: number;
  costUsd: number;
  running: string[];
  state: "eating" | "paused" | "idle";
}

/**
 * A self-update of boros waiting to apply (FIX-75). `batched`: merges are collected and cards keep starting until
 * `applyAt`; `draining`: no new card starts, and cards still running at `applyAt` are checkpointed.
 */
export interface FeastUpdate {
  state: "batched" | "draining";
  /** ISO time the batch window closes, or the drain deadline. */
  applyAt: string;
  /** Merges and checkout moves collected in the batch. */
  merges: number;
  /**
   * Present when the batch is a patch release (boros#1390), which Update now can release early: whether it was asked
   * for, and why it waits once its window closed or it was asked for (null while the window is open). `batch` names
   * the batch (the commit of its oldest merge): Update now sends it, so a tap on a batch already gone starts nothing.
   */
  release?: {
    batch: string;
    requested: boolean;
    waiting: FeastUpdateWait | null;
  };
  /**
   * Present only once the update is past its drain deadline (boros#1704): what it still waits for (cards in review, a
   * merge, turns under way), since when it was due (ISO), and whether new cards start meanwhile (`cardsStart`: the
   * update gives way to that work, FIX-160) or are held until it applies. The board never shows the deadline as a time
   * to come.
   */
  waitsFor?: {
    work: string[];
    since: string;
    cardsStart: boolean;
  };
}

/**
 * Why a batched patch release has not gone out yet: main's CI not green (`main_ci`), a retry after a failed step
 * (`retry`), a release pull request under way (`in_progress`), the global kill switch (`kill_switch`), boros offline
 * (`offline`), or it starts on the next tick (`starting`). `until` is the ISO time of the next try.
 */
export interface FeastUpdateWait {
  reason: "main_ci" | "retry" | "in_progress" | "kill_switch" | "offline" | "starting";
  until?: string;
}

export interface FeastState {
  projects: FeastProject[];
  agentsRunning: number;
  agentsAllowed: number;
  limitedBy: string | null;
  /** The self-update waiting to apply, or null when none is due. */
  update: FeastUpdate | null;
  /** Self-consumption (boros#1202): its mode and, while it starts nothing, why. */
  selfConsumption: {
    mode: SelfConsumptionMode;
    /** Why nothing starts now, or null while a card runs or can start. */
    reason: string | null;
  };
}

/**
 * A write to a path agents cannot write themselves (skills, agents, commands, hooks). A fang asks for it, the
 * heart validates it, and only after the user's biometric approval writes it into the card's worktree.
 */
export const WRITE_REQUEST_KINDS = ["prey", "content"] as const;
export const WriteRequestKind = z.enum(WRITE_REQUEST_KINDS);
export type WriteRequestKind = z.infer<typeof WriteRequestKind>;

export const WriteRequestFile = z.object({
  /** Relative to the root of the card's repository. */
  path: z.string().min(1),
  /** Null when the file does not exist yet. */
  current: z.string().nullable(),
  proposed: z.string(),
});
export type WriteRequestFile = z.infer<typeof WriteRequestFile>;

export const WriteRequest = z.object({
  id: z.string(),
  project: z.string(),
  card: z.string(),
  /** "prey": files the heart read from the prey itself. "content": files authored by the fang. */
  kind: WriteRequestKind,
  /** What the user is told about the origin, e.g. "identical to testing@1.0.0". */
  label: z.string(),
  /** Prey copies only: `<item>@<version>`. */
  item: z.string().optional(),
  files: z.array(WriteRequestFile).min(1),
  /** Unified diff of every file against the worktree, as the user reviews it (truncated when very long). */
  diff: z.string(),
});
export type WriteRequest = z.infer<typeof WriteRequest>;

/** Swap a decision (ADR 0025): to the named option, or to the other one when the decision had exactly two. */
export const SwapDecisionRequest = z.strictObject({
  option: z.string().trim().min(1).max(2_000).optional(),
});
export type SwapDecisionRequest = z.infer<typeof SwapDecisionRequest>;

// ---------- run summaries (UI-35) ----------

/** What a run summary covers: an eat, or a `lick all`. */
export const RUN_KINDS = ["eat", "lick_all"] as const;
export const RunKind = z.enum(RUN_KINDS);
export type RunKind = z.infer<typeof RunKind>;

/** A card a run summary names, with the open digest item about it (null when there is none to act on). */
const RunCard = z.object({ card: z.string(), title: z.string() });

const WithItem = { item: DigestItem.nullable() };

/** How a card interviewed by `lick all` ended. */
export const INTERVIEW_OUTCOMES = ["promoted", "cancelled", "backlog", "gave_up", "other"] as const;
export const InterviewOutcome = z.enum(INTERVIEW_OUTCOMES);
export type InterviewOutcome = z.infer<typeof InterviewOutcome>;

export const RunTokens = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheWrite: z.number().int().nonnegative(),
  /** Every token counted: input, output and cache. */
  total: z.number().int().nonnegative(),
  /** Null when no call's cost is known. */
  costUsd: z.number().nonnegative().nullable(),
});
export type RunTokens = z.infer<typeof RunTokens>;

/** GET /api/projects/:slug/runs/:id/summary: what an eat or a lick all did, frozen when it ended. */
export const RunSummary = z.object({
  id: z.number().int().positive(),
  project: z.string(),
  kind: RunKind,
  startedAt: z.string(),
  endedAt: z.string(),
  /** Whether the user has seen it: an unseen summary opens by itself on the next visit. */
  seen: z.boolean(),
  /** Eat: cards merged during the run. */
  merged: z.array(RunCard),
  /** Eat: cards that ran and are blocked, why, and what boros did about it. */
  blocked: z.array(RunCard.extend({ cause: z.string(), action: z.string(), ...WithItem })),
  /** Cards created during the run: fixes (FIX-N from fangs' findings) and other follow-ups. */
  created: z.array(RunCard.extend({ kind: z.enum(["fix", "follow-up"]), status: z.string() })),
  /** Provisional decisions taken during the run (lick all: the judge's), to audit. */
  decisions: z.array(
    z.object({
      id: z.string(),
      card: z.string(),
      question: z.string(),
      choice: z.string(),
      confidence: z.string(),
      door: z.string(),
      ...WithItem,
    }),
  ),
  /** Eat: cards waiting for the user when it ended. */
  needsYou: z.array(RunCard.extend({ status: z.string(), why: z.string(), ...WithItem })),
  /** Eat: the tokens the project used during the run. */
  tokens: RunTokens,
  /** Eat: what comes next, one line each. */
  next: z.array(z.string()),
  /** Lick all: each card it queued and how its interview ended. */
  interviewed: z.array(RunCard.extend({ outcome: InterviewOutcome, status: z.string() })),
  /** Lick all: interviews that failed, and why. */
  failures: z.array(RunCard.extend({ why: z.string(), ...WithItem })),
  /** Lick all: the Ready queue when it ended. */
  ready: z.array(RunCard),
});
export type RunSummary = z.infer<typeof RunSummary>;

/** GET /api/runs/unseen: ended runs the user has not seen yet, oldest first. */
export const UnseenRun = z.object({
  id: z.number().int().positive(),
  project: z.string(),
  kind: RunKind,
  endedAt: z.string(),
});
export type UnseenRun = z.infer<typeof UnseenRun>;

// ---------- flow metrics (HEART-101) ----------

/** `count` of `total`; `rate` is null when there is nothing to divide. */
export const FlowShare = z.object({
  rate: z.number().min(0).max(1).nullable(),
  count: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type FlowShare = z.infer<typeof FlowShare>;

/** The median of `samples` durations; null without any. */
export const FlowDuration = z.object({
  medianMs: z.number().nonnegative().nullable(),
  samples: z.number().int().nonnegative(),
});
export type FlowDuration = z.infer<typeof FlowDuration>;

/**
 * GET /api/projects/:slug/metrics: how work flowed over the last 7 days. "Merged cards" are those an agent (fang or
 * rescue) worked on and boros merged in the window.
 */
export const FlowMetrics = z.object({
  project: z.string(),
  since: z.string(),
  until: z.string(),
  /** Merged cards, of those that either merged or ran in the window and are now blocked or cancelled. */
  mergeRate: FlowShare,
  /** Times review asked a merged card for changes, per merged card. */
  fixRounds: z.object({
    average: z.number().nonnegative().nullable(),
    rounds: z.number().int().nonnegative(),
    cards: z.number().int().nonnegative(),
  }),
  /** Merged cards that needed nothing from the user: no message, approval or retry. */
  unattended: FlowShare,
  /** From a merged card's creation to its merge. */
  leadTime: FlowDuration,
  /** From asking the user to approve a merge to the approval, for approvals given in the window. */
  approvalWait: FlowDuration,
  /** Merged cards that a fix card created after the merge names. */
  changeFail: FlowShare,
});
export type FlowMetrics = z.infer<typeof FlowMetrics>;

// ---------- SLOs (boros#1200) ----------

/** boros's five SLOs (apps/heart/src/slo), in the order they are reported. */
export const SloIdSchema = z.enum(["decisions", "release", "board", "ready", "blocked"]);
export type SloIdName = z.infer<typeof SloIdSchema>;

/** One SLO measured over its window: the share of good outcomes against its target, and its error budget. */
export const SloResultView = z.object({
  id: SloIdSchema,
  /** Share of good outcomes the SLO asks for, 0..1. */
  target: z.number().min(0).max(1),
  /** Share of good outcomes measured, 0..1 (1 when nothing was counted). */
  value: z.number().min(0).max(1),
  /** Outcomes counted in the window, and how many were bad. */
  total: z.number().int().nonnegative(),
  bad: z.number().int().nonnegative(),
  /** Share of the error budget left, 0..1. */
  budgetLeft: z.number().min(0).max(1),
  /** The bad outcomes exceed what the target allows. */
  burned: z.boolean(),
  /** The window, as ISO 8601 instants. */
  window: z.object({ from: z.string(), to: z.string() }),
  /**
   * The same SLO over its short window (`slo.shortWindowHours`, boros#1375): the error budget policy holds features
   * only while an SLO is burned and still burning there. `since`: the short window's first bad outcome while burning.
   */
  short: z
    .object({
      hours: z.number().positive(),
      total: z.number().int().nonnegative(),
      bad: z.number().int().nonnegative(),
      burning: z.boolean(),
      since: z.string().nullable(),
      window: z.object({ from: z.string(), to: z.string() }),
    })
    .optional(),
});
export type SloResultView = z.infer<typeof SloResultView>;

/**
 * GET /api/slo, and the boros project's digest: boros's SLOs over their window (7 days by default) and whether any is
 * burned (the error budget policy, boros#1199).
 */
export const SloReportView = z.object({
  at: z.string(),
  slos: z.array(SloResultView),
  burned: z.boolean(),
});
export type SloReportView = z.infer<typeof SloReportView>;

/** Where a card stands in the merge queue (FIX-57). `approval`: a high-risk card waiting for the user's approval. */
export const QueueState = z.enum(["approval", "queued", "testing", "merging"]);
export type QueueState = z.infer<typeof QueueState>;

/** A card in the merge queue, or waiting for the user's approval to join it. */
export const QueueEntryView = z.object({
  project: z.string(),
  card: z.string(),
  title: z.string(),
  repo: z.string(),
  risk: Risk,
  /** Join order: lower joined earlier. */
  seq: z.number(),
  joinedAt: z.string(),
  critical: z.boolean(),
  /** A fix card: among critical cards, critical fixes merge first (ADR 0052). */
  fix: z.boolean().optional(),
  dependsOn: z.array(z.string()),
  files: z.array(z.string()),
  /** Lines its branch changes. */
  diffSize: z.number(),
  /** Its own CI must pass: it is never tested only together with other cards. */
  solo: z.boolean().optional(),
  pr: z.object({ number: z.number(), url: z.string() }).nullable(),
  state: QueueState,
  /** What it is doing now, in a few words ("tested with APP-3"). */
  note: z.string().optional(),
});
export type QueueEntryView = z.infer<typeof QueueEntryView>;

/** A card that left the merge queue, and why. */
export const QueueRemoval = z.object({
  project: z.string(),
  card: z.string(),
  title: z.string(),
  at: z.string(),
  outcome: z.enum(["merged", "dropped", "culprit", "left"]),
  reason: z.string(),
});
export type QueueRemoval = z.infer<typeof QueueRemoval>;

/**
 * GET /api/projects/:slug/train (or /api/train for every project): the Approvals page. `waiting`: high-risk cards
 * waiting for the user's approval; `queue`: every queued card, any risk, in merge order; `removed`: recent removals.
 */
export const ApprovalTrain = z.object({
  waiting: z.array(QueueEntryView),
  queue: z.array(QueueEntryView),
  removed: z.array(QueueRemoval),
});
export type ApprovalTrain = z.infer<typeof ApprovalTrain>;

/** GET /api/projects/:slug/cards: a card as the board shows it. */
export const BoardCard = Card.extend({
  /** Board only, never stored (HEART-146): set once a fang or chew session worked on the card. */
  hasRun: z.boolean().optional(),
});
export type BoardCard = z.infer<typeof BoardCard>;

/** Where a card the user drops from an approval batch goes. */
export const DropTo = z.enum(["ready", "cancelled"]);
export type DropTo = z.infer<typeof DropTo>;

/** POST /api/train/approve: approve the kept cards and drop the others, with one biometric confirmation. */
export const ApproveBatchRequest = z.object({
  approve: z.array(z.object({ project: z.string(), card: z.string() })).max(200),
  drop: z
    .array(
      z.object({
        project: z.string(),
        card: z.string(),
        to: DropTo,
        reason: z.string().max(500).optional(),
      }),
    )
    .max(200)
    .default([]),
});
export type ApproveBatchRequest = z.infer<typeof ApproveBatchRequest>;

/**
 * What `boros status` reads from GET /api/health: the build the heart booted on and the folder it runs from (null
 * from a heart that does not say yet).
 */
export const HeartRuns = z.object({
  heart: z.object({ version: z.string(), commit: z.string().nullable() }),
  checkout: z.string().nullable().default(null),
});
export type HeartRuns = z.infer<typeof HeartRuns>;

/** One kill switch (HEART-36): engaged since `at`, with the reason given. */
export const KillState = z.object({ at: z.string(), reason: z.string() });
export type KillState = z.infer<typeof KillState>;

export const BREAKER_STATES = ["closed", "open", "half_open"] as const;
export const BreakerState = z.enum(BREAKER_STATES);
export type BreakerState = z.infer<typeof BreakerState>;

/**
 * A project's circuit breaker (HEART-36). `open`: no new card starts until `halfOpenAt`; `half_open`: one card may
 * start (`trial` once it has), its merge closes the breaker and its failure opens it again.
 */
export const BreakerView = z.object({
  state: BreakerState,
  /** Why it opened; null while closed. */
  cause: z.string().nullable(),
  openedAt: z.string().nullable(),
  halfOpenAt: z.string().nullable(),
  /** The half-open card, once it started. */
  trial: z.string().nullable(),
});
export type BreakerView = z.infer<typeof BreakerView>;

/** GET /api/safety: the global kill switch, and each project's kill switch and breaker. */
export const SafetyState = z.object({
  global: KillState.nullable(),
  projects: z.array(z.object({ project: z.string(), kill: KillState.nullable(), breaker: BreakerView })),
});
export type SafetyState = z.infer<typeof SafetyState>;

/** POST /api/safety/kill: engage or release the kill switch of a project, or the global one (no project). */
export const KillRequest = z.strictObject({
  project: z.string().trim().min(1).optional(),
  engaged: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});
export type KillRequest = z.infer<typeof KillRequest>;
