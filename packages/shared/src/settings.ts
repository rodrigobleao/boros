import { z } from "zod";

export const RISK_LEVELS = ["low", "medium", "high"] as const;
export const Risk = z.enum(RISK_LEVELS);
export type Risk = z.infer<typeof Risk>;

/**
 * How loud an event is (ADR 0026): `passive` never pushes (the notification center and the digest only), `active`
 * pushes in the work and awake periods, `time_sensitive` pushes in every period.
 */
export const NOTIFICATION_LEVELS = ["passive", "active", "time_sensitive"] as const;
export const NotificationLevel = z.enum(NOTIFICATION_LEVELS);
export type NotificationLevel = z.infer<typeof NotificationLevel>;

export const TIERS = ["reasoning", "standard", "fast"] as const;
export const Tier = z.enum(TIERS);
export type Tier = z.infer<typeof Tier>;

/** `acp`: any agent that speaks the Agent Client Protocol over stdio (OpenCode: `opencode acp`). */
export const RUNTIMES = ["claude", "codex", "fake", "acp"] as const;
export const RuntimeId = z.enum(RUNTIMES);
export type RuntimeId = z.infer<typeof RuntimeId>;

/** How hard the model thinks before it answers, from cheapest to deepest. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/** Runtimes whose adapter passes an effort level to the model; the others ignore a role's effort. */
export const EFFORT_RUNTIMES: readonly RuntimeId[] = ["claude", "fake"];

export function supportsEffort(runtime: RuntimeId): boolean {
  return EFFORT_RUNTIMES.includes(runtime);
}

/**
 * `judge` answers fangs' and autonomous interviews' questions instead of the user (brain/protocols/judge.md).
 * `rescue` takes one third round, by a stronger AI, when the review kept requesting changes (HEART-112).
 * `scope` narrows a card's folder write scope to the files it needs, from their first lines (FIX-234): a cheap model.
 */
export const ROLES = [
  "head",
  "interview",
  "planning",
  "fang",
  "chew",
  "handoff",
  "mechanical",
  "judge",
  "rescue",
  "scope",
] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

export const PERIODS = ["work", "awake", "sleep"] as const;
export const Period = z.enum(PERIODS);
export type Period = z.infer<typeof Period>;

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const Weekday = z.enum(WEEKDAYS);
export type Weekday = z.infer<typeof Weekday>;

export const EVENTS = [
  "head.question",
  "card.needs_decision",
  "card.research_request",
  "card.high_risk_approval",
  /** A fang waits for the user on the last, irreversible step of a one-way door. */
  "card.one_way_door",
  "card.blocked",
  "card.started",
  "card.pr_opened",
  "card.review_changes",
  "card.finished",
  "card.budget_alert",
  "card.handoff",
  "eat.started",
  "eat.paused",
  "eat.resumed",
  "eat.finished",
  /** A `lick all` ended: its run summary is ready (UI-35). */
  "lick.finished",
  "feasting.started",
  "feasting.finished",
  "usage.50",
  "usage.75",
  "usage.90",
  "usage.weekly_reserve",
  /** A runtime's quota window reset (on time or early): work paused for it resumes. */
  "usage.reset",
  "version.ready_to_shed",
  "brain.update_available",
  "heart.problem",
  /** The machine or the network failed (a full disk, no memory, a dropped connection): not a bug of boros. */
  "machine.problem",
  /** Free disk fell under scheduler.minFreeDiskGb: no new card starts until it has room again. */
  "disk.low",
  /** The janitor deleted boros's oldest leftovers because its disk footprint went over the budget. */
  "disk.cleaned",
  /** A repository's default branch is red: no new card starts on it until it is green again (FIX-110). */
  "main.red",
  /** A project's daily digest (ADR 0026). */
  "digest.ready",
  /** A project's circuit breaker opened: no new card of it starts until the cool-down ends (HEART-36). */
  "breaker.opened",
] as const;
export const EventName = z.enum(EVENTS);
export type EventName = z.infer<typeof EventName>;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const ratio = z.number().min(0).max(1);

export const RuntimeConfig = z.object({
  enabled: z.boolean(),
  tiers: z.object({ reasoning: z.string(), standard: z.string(), fast: z.string() }),
  /** Models offered for a role besides the tiers' own (aliases or full ids the runtime accepts). */
  models: z.array(z.string().trim().min(1)).optional(),
  /**
   * The subscription plan, as the user names it (e.g. `max-20x`); empty = not said. Changing it tells boros the
   * limits changed: the runtime's quota readings are cleared until the next one.
   */
  plan: z.string().trim().optional(),
});

/**
 * The Agent Client Protocol runtime: the agent's command and what its own process needs besides the session's
 * policy. Its commands run under boros's OS sandbox, like every other runtime's.
 */
export const AcpRuntimeConfig = RuntimeConfig.extend({
  /** The agent's command and arguments (OpenCode: `[opencode, acp]`). */
  command: z.array(z.string().trim().min(1)).min(1),
  /** Folders the agent process writes for its own state (sessions, logs, caches); `~` is the home folder. */
  stateDirs: z.array(z.string().trim().min(1)),
  /** Domains the agent itself reaches (its model provider), besides the session's own allowed domains. */
  domains: z.array(z.string().trim().min(1)),
  /** Environment variables the agent process gets (OpenCode: OPENCODE_CONFIG_CONTENT to make it ask permission). */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "environment variable name"), z.string()),
});
export type AcpRuntimeConfig = z.infer<typeof AcpRuntimeConfig>;

/** The ACP runtime when a settings file predates it: off, with OpenCode's command. */
const ACP_DEFAULT: AcpRuntimeConfig = {
  enabled: false,
  tiers: { reasoning: "default", standard: "default", fast: "default" },
  command: ["opencode", "acp"],
  stateDirs: [],
  domains: [],
  env: {},
};

/** An entry of the old per-role matrix (before ADR 0031): still accepted in settings files and converted on load. */
export const RoleAssignment = z.object({
  runtime: RuntimeId,
  tier: Tier,
  /** A model chosen for this action; absent = the tier's model. */
  model: z.string().trim().min(1).optional(),
  /** The effort for this action; absent = the runtime's default. Ignored by runtimes without effort support. */
  effort: Effort.optional(),
  /** Only for cards of these risk levels. Empty or absent = all. */
  risks: z.array(Risk).optional(),
});
export type RoleAssignment = z.infer<typeof RoleAssignment>;

/** How an AI is paid for: a plan's quota, an API key (through the heart's proxy), or a model run on this Mac. */
export const AUTH_KINDS = ["subscription", "apiKey", "local"] as const;
export const AuthKind = z.enum(AUTH_KINDS);
export type AuthKind = z.infer<typeof AuthKind>;

/** What an AI can do (ADR 0031): routing only gives a role to an entry that has what the role needs. */
export const AiCapabilities = z.object({
  /** Calls tools in an agent loop (reads and edits files, runs commands). */
  toolUse: z.boolean(),
  /** The model's context window, in tokens. */
  contextWindow: z.number().int().positive(),
  /** Thinks before it answers. */
  reasoning: z.boolean(),
  /** Its runtime runs every command inside boros's sandbox policy. */
  sandbox: z.boolean(),
  /** Can search and read the web. */
  web: z.boolean(),
  /** Its runtime can resume a session after a restart. */
  resume: z.boolean(),
});
export type AiCapabilities = z.infer<typeof AiCapabilities>;
export type Capability = keyof AiCapabilities;

/** Executors change files and run commands: they need tool use and the sandbox. Other roles need nothing more. */
export const ROLE_CAPABILITIES: Record<Role, readonly Exclude<Capability, "contextWindow">[]> = {
  head: [],
  interview: [],
  planning: [],
  fang: ["toolUse", "sandbox"],
  chew: [],
  handoff: ["toolUse", "sandbox"],
  mechanical: [],
  judge: [],
  rescue: ["toolUse", "sandbox"],
  scope: [],
};

/** Roles whose sessions execute a card's work: their runtime must also pass the isolation test (ADR 0003). */
export const EXECUTOR_ROLES: readonly Role[] = ["fang", "handoff", "rescue"];

const aiId = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, "lower-case id: letters, digits, . _ -");

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "environment variable name");

/** An HTTPS base URL with no credentials, query or fragment: the only place an API key is ever sent. */
const httpsBase = z
  .string()
  .trim()
  .regex(
    /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~!$&'()*+,;=:%/-]*)?$/,
    "an https:// base URL without credentials, query or fragment",
  );

/**
 * Where an `apiKey` entry's model is served (HEART-57). The runtime never gets the key: it gets the heart's loopback
 * proxy URL in `urlEnv` and a per-session token in `tokenEnv`, and the proxy swaps the token for the key from the
 * macOS Keychain (`boros key set <id>`) and forwards to `baseUrl` only.
 */
export const ApiEndpoint = z.object({
  /** The provider's base URL (`https://api.anthropic.com`); request paths are appended to it. */
  baseUrl: httpsBase,
  /** The variable the runtime reads its base URL from (`ANTHROPIC_BASE_URL`). */
  urlEnv: envName,
  /** The variable the runtime reads its API key from (`ANTHROPIC_API_KEY`): it holds the session's token. */
  tokenEnv: envName,
});
export type ApiEndpoint = z.infer<typeof ApiEndpoint>;

/**
 * One AI of the catalogue (ADR 0056): a model on a runtime and what it can do. Which roles it plays, for which
 * risks and in which order, is the routing matrix's (`routing.matrix`).
 */
export const AiEntry = z.object({
  id: aiId,
  runtime: RuntimeId,
  /** The model as the runtime names it (an alias or a full id). */
  model: z.string().trim().min(1),
  /** Who made the model (anthropic, openai…): a review goes to another family than the author's when it can. */
  family: z.string().trim().min(1),
  authKind: AuthKind,
  capabilities: AiCapabilities,
  /** How hard the model thinks; absent = the runtime's default. Ignored by runtimes without effort support. */
  effort: Effort.optional(),
  /** The runtime's tier this model stands for, as sessions show it; absent = the tier that names the model. */
  tier: Tier.optional(),
  /** Required for `apiKey` entries: the endpoint the heart's key proxy forwards to. */
  endpoint: ApiEndpoint.optional(),
});
export type AiEntry = z.infer<typeof AiEntry>;

/**
 * An entry of the ordered AI list of ADR 0031 (before the matrix): the roles it played and the highest risk it was
 * trusted with. Still accepted in settings files and patches, and converted to the matrix on load.
 */
export const LegacyAiEntry = AiEntry.extend({ roles: z.array(Role), riskCeiling: Risk });
export type LegacyAiEntry = z.infer<typeof LegacyAiEntry>;

/** An ordered list of AI ids: the first usable one plays the role, the next ones are its fallbacks. */
export const RoutingChain = z.array(aiId);
export type RoutingChain = z.infer<typeof RoutingChain>;

/**
 * One role's row of the routing matrix (ADR 0056): its default chain (also used for work without a card risk), a
 * chain per risk (null: inherited from the row default) and whether a review avoids the author's model family.
 */
export const RoutingRow = z.object({
  default: RoutingChain.min(1),
  low: RoutingChain.min(1).nullable(),
  medium: RoutingChain.min(1).nullable(),
  high: RoutingChain.min(1).nullable(),
  /** Prefer an AI of another family than the author's (the fang's): explicit, never implied by the role. */
  alternateFamily: z.boolean(),
});
export type RoutingRow = z.infer<typeof RoutingRow>;

/** The `scope` row when a matrix predates it (FIX-234): mechanical scope questions go to cheap models. */
export const SCOPE_ROW_DEFAULT: RoutingRow = {
  default: ["claude-haiku", "claude-sonnet"],
  low: null,
  medium: null,
  high: null,
  alternateFamily: false,
};

export const RoutingMatrix = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !("scope" in value)
      ? { ...value, scope: SCOPE_ROW_DEFAULT }
      : value,
  z.record(Role, RoutingRow),
);
export type RoutingMatrix = z.infer<typeof RoutingMatrix>;

/** The chain a role uses at a risk, and whether it is set in its cell or inherited from the row default. */
export function chainFor(
  row: RoutingRow,
  risk: Risk | null,
): { chain: RoutingChain; source: "cell" | "row" } {
  const cell = risk === null ? null : row[risk];
  return cell ? { chain: cell, source: "cell" } : { chain: row.default, source: "row" };
}

const RISK_RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };

/** Whether an entry with this ceiling may take work of this risk (no risk: any ceiling). */
export function withinCeiling(ceiling: Risk, risk: Risk | null): boolean {
  return risk === null || RISK_RANK[ceiling] >= RISK_RANK[risk];
}

/** The capabilities a role needs that an entry lacks. */
export function missingCapabilities(entry: Pick<AiEntry, "capabilities">, role: Role): Capability[] {
  return ROLE_CAPABILITIES[role].filter((c) => !entry.capabilities[c]);
}

export const ScheduleRule = z.object({
  days: z.array(Weekday).min(1),
  from: time,
  to: time,
  period: Period,
});
export type ScheduleRule = z.infer<typeof ScheduleRule>;

/** A package-manager cache that executors may write, one folder per project and tool. */
export const CacheDir = z.object({
  /** Environment variables that point the tool at the folder (several when its major versions differ). */
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "environment variable name")).min(1),
  /**
   * Lock folders the tool insists on creating at a fixed path under /tmp, shared by every project (pnpm >= 11
   * ignores TMPDIR for them). `{uid}` is the user's id. Only folders directly under /tmp are allowed.
   */
  locks: z
    .array(
      z.string().regex(/^\/tmp\/[A-Za-z0-9._-]+(\{uid\}[A-Za-z0-9._-]*)?$/, "a folder directly under /tmp"),
    )
    .default([]),
});
export type CacheDir = z.infer<typeof CacheDir>;

/** The tool name becomes a folder name: no separators and no leading dot. */
const toolName = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "tool name");

/**
 * A rule of implied write scope (FIX-229): a scope entry `when` matches, and no `except` glob does, also writes the
 * files of `add`. Their templates take `{card}` (the card's id), `{dir}` (the entry's folder), `{base}` (its name
 * without extension), `{ext}` (its extension) and `{unnumbered}` (its name without a leading `NNNN-` or `*-`). With
 * `onlyNew`, only an entry naming a file the repository does not have yet (or a pattern, which may add one) implies.
 */
export const ImpliedScopeRule = z.object({
  when: z.string().min(1),
  except: z.array(z.string().min(1)).default([]),
  onlyNew: z.boolean().default(false),
  add: z.array(z.string().min(1)).min(1),
});
export type ImpliedScopeRule = z.infer<typeof ImpliedScopeRule>;

export const SettingsSchema = z.object({
  runtimes: z.object({
    claude: RuntimeConfig,
    codex: RuntimeConfig,
    fake: RuntimeConfig,
    acp: AcpRuntimeConfig.default(ACP_DEFAULT),
  }),
  /**
   * The AI catalogue (ADR 0056): every AI routing may use. The old ordered list (ADR 0031) and the older `roles`
   * matrix are converted to the catalogue and `routing.matrix` on load.
   */
  ais: z
    .array(AiEntry)
    .min(1)
    .refine((list) => new Set(list.map((e) => e.id)).size === list.length, "AI ids must be unique")
    .refine(
      (list) => list.every((e) => e.authKind !== "apiKey" || e.endpoint !== undefined),
      "an apiKey AI needs an endpoint (baseUrl, urlEnv, tokenEnv)",
    ),
  routing: z.object({
    /** How long an AI that failed for availability rests when its runtime gives no reset time. */
    cooldownMinutes: z.number().positive(),
    /** Who plays each role at each risk, in order (ADR 0056). */
    matrix: RoutingMatrix,
  }),
  feast: z.object({
    stopAtUsage: ratio,
    autoResume: z.boolean(),
    /** While work is paused for quota, how often the heart tries again in case the provider reset it early. */
    quotaRetryMinutes: z.number().positive(),
    /** project slug -> share (0..100). Normalized to sum 100 among active eats. */
    shares: z.record(z.string(), z.number().min(0).max(100)),
    /**
     * Eat-locked project slugs (FIX-232): nothing turns their eat on (eat, operator, Feast, Always Feasting, the quota
     * auto-resume) until the user removes the slug from this list.
     */
    eatLocked: z.array(z.string()).default([]),
  }),
  alwaysFeasting: z.object({
    enabled: z.boolean(),
    safetyMarginMinutes: z.number().int().min(0),
    idleMinutes: z.number().int().min(0),
    recomputeMinutes: z.number().int().min(1),
    minSamples: z.number().int().min(1),
    coldStartHours: z.number().min(0),
    weeklyReserve: ratio,
    eligibleRisks: z.array(Risk),
  }),
  scheduler: z.object({
    maxAgents: z.number().int().min(1).max(32),
    cpuLimit: ratio,
    memoryLimit: ratio,
    maxMergeQueue: z.number().int().min(1),
    /** Under this many free GB on the volumes of the worktrees and temp folders, no new card starts. */
    minFreeDiskGb: z.number().min(0),
    /**
     * The drain before a supervisor update (ADR 0058): when a self-update replaces the session supervisor, no new card
     * or interview starts and running cards get this long to end before they are checkpointed and resumed in their own
     * runtime session after the restart. A heart-only update never drains: its sessions keep running.
     */
    updateDrainMinutes: z.number().min(0),
    /**
     * Merges into boros are collected this long before the self-update applies, so frequent merges restart the heart
     * once per window; cards keep starting meanwhile. A critical fix, a rescue or a change to the update or recovery
     * code applies without waiting. 0 applies at once.
     */
    updateBatchMinutes: z.number().min(0),
    /**
     * Optimistic concurrency (FIX-87): how many cards may write the same file at once. Overlaps are resolved when the
     * later card merges; 1 makes any overlap wait, as before.
     */
    sharedFileConcurrency: z.number().int().min(1).max(32),
    /**
     * When more than this share of the last 20 merges needed conflict rework, the shared-file limit drops by one; it
     * goes back once the share falls under half of it.
     */
    maxConflictShare: ratio,
    /** Globs whose overlaps never block, besides lockfiles and changelogs (always mergeable). */
    mergeablePaths: z.array(z.string().min(1)),
    /** Globs two cards never write at once, besides migrations (always exclusive). */
    exclusivePaths: z.array(z.string().min(1)),
    /**
     * The most entries a Ready card's write scope may hold (HEART-114): create_cards and promote_card refuse a card
     * above it, and a Ready card above it is split by a replan session before it starts.
     */
    scopeCap: z.number().int().min(1).default(20),
    /**
     * How many scope narrowings (a folder write scope narrowed to the files a card needs, by the `scope` role) run at
     * once (FIX-234). Only cards about to start are narrowed; the others wait their turn.
     */
    scopeNarrowings: z.number().int().min(1).default(2),
    /**
     * When the lowest milestone with open work has fewer open cards than this, the next milestone's near-term
     * backlog cards are promoted to Ready (HEART-148, delivery waves of ADR 0066). 0 never promotes a wave.
     */
    wavePromoteAt: z.number().int().min(0).default(3),
    /**
     * Implied write scope (FIX-229): files every card of a kind needs, added to its scope by create_cards,
     * promote_card and the replan, keyed by a name of the rule (a record, so the Settings page shows each field).
     * Implied entries never count toward scopeCap.
     */
    impliedScope: z.record(z.string().min(1), ImpliedScopeRule).default({}),
  }),
  quality: z.object({
    maxReviewRounds: z.number().int().min(1),
    cardFailureLimit: z.number().int().min(1),
    loopDetection: z.number().int().min(2),
    approvalRisks: z.array(Risk),
    /**
     * How many days a test that failed and then passed on the same commit stays quarantined (FIX-139): a CI failure of
     * only quarantined tests re-runs once and never blocks a card. After it, the test counts again.
     */
    flakyQuarantineDays: z.number().min(0),
  }),
  cards: z.object({
    defaultTokenBudget: z.number().int().positive(),
    budgetAlert: ratio,
    // `stallMinutes` moved to supervision.stallMinutes (HEART-122); an older file's value is migrated on load.
  }),
  interview: z.object({
    maxQuestionsPerRound: z.number().int().min(1).max(10),
    /** How many interview chats `lick all` keeps open at once, by the queue's mode (ADR 0030). */
    maxParallel: z.object({
      autonomous: z.number().int().min(1).max(20),
      manual: z.number().int().min(1).max(20),
    }),
    /** How many times in a row an autonomous interview's head hears its failed actions' error and tries again. */
    actionRetries: z.number().int().min(0).max(10),
  }),
  commands: z.object({
    confirm: z.array(z.enum(["bite", "eat", "shed", "evolve", "coil", "hatch"])),
  }),
  notifications: z.object({
    defaultPeriod: Period,
    schedule: z.array(ScheduleRule),
    events: z.record(EventName, NotificationLevel),
    /** When each project's daily digest is sent (local HH:MM); null: when the sleep period ends. */
    digestAt: time.nullable(),
    /** Days an open routine digest item (merged, action, note) stays before boros acknowledges it as expired. */
    routineExpiryDays: z.number().int().min(1).default(7),
  }),
  transcripts: z.object({ retentionDays: z.number().int().min(1), maskSecrets: z.boolean() }),
  /**
   * The analysis archive (HEART-162): what the retention removes from the live tables and folders (transcripts and
   * messages of old sessions, old system events) is first appended to a monthly file under `~/.boros/archive`, which
   * nothing deletes. Off, the retention deletes them as before.
   */
  archive: z.object({ enabled: z.boolean().default(true) }).default({ enabled: true }),
  /** What boros may keep on disk (principle 9): the hourly janitor enforces it. */
  disk: z.object({
    /** boros's whole footprint (worktrees, stores, temp, transcripts, logs), in GB: over it, the oldest go first. */
    budgetGb: z.number().positive(),
    /** A heart log over this many MB is rotated (one previous copy is kept). */
    logMaxMb: z.number().positive(),
  }),
  /** The state database's continuous replica on another disk and its daily snapshots (ADR 0047). */
  state: z.object({
    /** Folder of the replica and its snapshots: on another disk than the state folder (`~` is the home folder). */
    replicaDir: z.string().trim().min(1),
    /** Seconds between two replications of a changed database: the most a restore can lose. */
    replicaSeconds: z.number().positive(),
    /** Days a daily VACUUM INTO snapshot is kept. */
    snapshotDays: z.number().int().min(1),
  }),
  projects: z.object({ root: z.string().min(1) }),
  sandbox: z.object({
    allowedDomains: z.array(z.string()),
    allowedCommands: z.array(z.string()),
    /** tool -> cache folder under ~/.boros/stores/<project>/<tool>. */
    cacheDirs: z.record(toolName, CacheDir),
  }),
  web: z.object({ port: z.number().int().min(1024).max(65535) }),
  /** How boros keeps its card cache in step with GitHub (the tick itself never calls GitHub). */
  github: z.object({
    /**
     * Seconds between two reconciles of a project's cards with GitHub; a longer `x-poll-interval` from GitHub wins.
     * 0 reconciles every time cards are read (tests).
     */
    reconcileSeconds: z.number().min(0),
    /**
     * The heart's one GitHub client (ADR 0067) sends one request at a time: least milliseconds between two writes
     * (GitHub asks for one second between mutating requests).
     */
    writeSpacingMs: z.number().int().min(0).max(60_000).default(1_000),
    /** Times one request is sent again after a rate-limit answer (it waits `retry-after` first). */
    rateLimitRetries: z.number().int().min(0).max(10).default(3),
    /** Requests of a rate budget kept for writes: below it, reads fail at once until the budget resets. */
    readReserve: z.number().int().min(0).max(5_000).default(100),
  }),
  /**
   * boros's own releases (ADR 0042, numbering ADR 0061, batching ADR 0078): a daily release, a patch release batched
   * from main's own fix, perf or heart commits (at once after a rescue, a critical card or an update/recovery change),
   * and the promotion of a proven daily to the next stable release.
   */
  release: z.object({
    /** When the daily release is cut (local HH:MM), if releasable commits exist. */
    dailyAt: time,
    /** How long the heart must run a daily release healthy before it becomes the next stable release (hours). */
    stableAfterHours: z
      .number()
      .min(1)
      .max(24 * 60),
    /**
     * How long a due patch release collects merges before it goes out once for all of them (minutes; 0: at once).
     * A rescue, a critical card or a change to the update or recovery code never waits for it (ADR 0078).
     */
    patchBatchMinutes: z
      .number()
      .min(0)
      .max(24 * 60)
      .default(60),
    /**
     * How long one step of a release (a git or GitHub call, the wait for the merge lock) may take before the release
     * is abandoned and tried again on the next tick (FIX-246).
     */
    stepTimeoutMinutes: z
      .number()
      .min(1)
      .max(24 * 60)
      .default(20),
  }),
  /** The eval suite of golden cases (ADR 0034). */
  evals: z.object({
    /** The private repository of eval cases; no agent session may read or write it. */
    dir: z.string().trim().min(1),
    /** How many times each case runs in a suite (pass@1 and pass^k). */
    k: z.number().int().min(1).max(10),
    /** The project's checks, run in the attempt's worktree by `sh -c` (a case may set its own). */
    checks: z.string().trim().min(1),
  }),
  /**
   * The kill switch and each project's circuit breaker (HEART-36): how many consecutive failures
   * open a breaker, and how long it stays open before one card may try (half-open).
   */
  safety: z
    .object({
      breakers: z.object({
        /** Consecutive red CI runs on a project's cards. */
        redCiRuns: z.number().int().min(1),
        /** Consecutive cards blocked because their review rounds ran out. */
        reviewExhaustedCards: z.number().int().min(1),
        /** Consecutive cards blocked for ci_failed, review_exhausted or crash. */
        blockedCards: z.number().int().min(1),
        /** How long an opened breaker waits before one card may start (half-open). */
        coolDownMinutes: z.number().positive(),
        /** The longest cool-down: each failed half-open try doubles it up to this. */
        maxCoolDownMinutes: z.number().positive(),
      }),
    })
    .default({
      breakers: {
        redCiRuns: 3,
        reviewExhaustedCards: 2,
        blockedCards: 3,
        coolDownMinutes: 30,
        maxCoolDownMinutes: 240,
      },
    }),
  /**
   * The sweep ledger (HEART-108): which of a fang's findings are small enough (documentation drift, cleanups) to be
   * recorded in the ledger instead of becoming cards. A bug, or a finding that blocks anything, is always a card.
   * Defaulted, so an older settings file without the section still loads.
   */
  sweep: z
    .object({
      /** Off: every finding becomes a card, as before the ledger. */
      enabled: z.boolean(),
      /** Repository-relative globs of documentation: a finding there that is not a bug is swept by rule. */
      docPatterns: z.array(z.string().trim().min(1)),
      /** Ask the judge about a finding no rule settles; without it, such a finding becomes a card. */
      judge: z.boolean(),
      /** At this many open items in a project's ledger, new findings become cards again until it is swept. */
      maxOpenItems: z.number().int().min(1),
      /** A finding's detail longer than this is not small: it becomes a card even when reported as a cleanup. */
      maxDetailChars: z.number().int().min(1).max(2_000),
      /**
       * Sweep cards (HEART-125): an area with this many open items gets a sweep card (an area is a repository's folder,
       * two levels deep). Defaulted, so a settings file from before sweep cards still loads.
       */
      cardMinItems: z.number().int().min(1).default(8),
      /** An area whose oldest open item is this many days old gets a sweep card, however few items it has. */
      cardMaxAgeDays: z.number().min(0).default(3),
      /** The most items one sweep card takes. */
      cardMaxItems: z.number().int().min(1).default(10),
      /** An item that failed this many sweeps goes to the judge: try again, promote it to a card, or drop it. */
      judgeAfterFailures: z.number().int().min(1).default(2),
    })
    .default({
      enabled: true,
      docPatterns: ["**/*.md", "**/*.mdx", "docs/**"],
      judge: true,
      maxOpenItems: 50,
      maxDetailChars: 800,
      cardMinItems: 8,
      cardMaxAgeDays: 3,
      cardMaxItems: 10,
      judgeAfterFailures: 2,
    }),
  /**
   * The supervision layer (HEART-107, HEART-122: fangs, chews and judges): how long an agent attempt may show no progress before its ladder steps in
   * (nudge, then kill-and-resume, then escalate), and how long an attempt may work before it is asked to wrap up.
   * 0 turns a limit off. Waiting for quota, the network or the user never counts.
   */
  supervision: z
    .object({
      /** Minutes without an agent event (working or waiting for the model) before an attempt is stalled. */
      stallMinutes: z.number().min(0),
      /** Minutes a running tool may show no CPU and no new output before the attempt is stalled. */
      toolStallMinutes: z.number().min(0),
      /** Minutes of active work after which an attempt resumes with a wrap-up; a second cap escalates. */
      attemptCapMinutes: z.number().min(0),
    })
    .default({ stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 240 }),
  /**
   * The thresholds of the detector registry's system-level detectors (HEART-129), read from the event log on every
   * tick. Defaulted, so a settings file from before the registry still loads.
   */
  detectors: z
    .object({
      /** At least `minStarts` cards started in the first half of the window, and none merged in the whole window. */
      throughput: z.object({
        windowMinutes: z.number().positive(),
        minStarts: z.number().int().min(1),
      }),
      /** At least `blockedCards` cards of one project blocked within the window. */
      bursts: z.object({
        windowMinutes: z.number().positive(),
        blockedCards: z.number().int().min(2),
      }),
      /** At least `cards` cards blocked within the window after one system event (a release, offline, quota…). */
      sharedCauses: z.object({
        windowMinutes: z.number().positive(),
        cards: z.number().int().min(2),
      }),
      /** A card entering one status `repeats` times, or `connectivityChanges` connectivity changes, within the window. */
      flapping: z.object({
        windowMinutes: z.number().positive(),
        repeats: z.number().int().min(2),
        connectivityChanges: z.number().int().min(2),
      }),
      /**
       * A card blocked or in needs_decision, or an eating (or finished) project with Ready cards and nothing running,
       * for `minutes` with no automatic retry, quota pause or update pending: the project's head is woken (HEART-155).
       * Defaulted on its own, so a settings file with the older section still loads.
       */
      waitingOnHuman: z.object({ minutes: z.number().positive() }).default({ minutes: 15 }),
    })
    .default({
      throughput: { windowMinutes: 180, minStarts: 3 },
      bursts: { windowMinutes: 30, blockedCards: 3 },
      sharedCauses: { windowMinutes: 30, cards: 3 },
      flapping: { windowMinutes: 60, repeats: 3, connectivityChanges: 6 },
      waitingOnHuman: { minutes: 15 },
    }),
  /**
   * Incidents (HEART-98): an incident opened from a detector's signal is resolved only once its detector has stayed
   * quiet for `quietMinutes`. Defaulted, so a settings file from before incidents still loads.
   */
  incidents: z
    .object({
      quietMinutes: z.number().min(0),
    })
    .default({ quietMinutes: 30 }),
  /**
   * The session start limiter (HEART-167): every new agent session is admitted through it. At most `startsPerMinute`
   * sessions start in any minute, and at most `maxConcurrent` sessions that are not fangs work at once (fangs keep
   * `scheduler.maxAgents`); the rest wait in a queue by priority, never dropped. Defaulted, so an older settings file
   * still loads.
   */
  sessions: z
    .object({
      startsPerMinute: z.number().int().min(1).default(6),
      maxConcurrent: z.number().int().min(1).default(4),
    })
    .default({ startsPerMinute: 6, maxConcurrent: 4 }),
  /**
   * The spend-rate alarm (HEART-168). When sessions that are not fangs raise the session (5-hour) window more than
   * `windowPct` points within `minutes`, or one of their roles spends more than `roleUsdPerHour` USD in an hour, boros
   * raises one time-sensitive heart.problem, pauses new sessions that are not fangs or chats (running ones finish) and
   * wakes the head. The pause lifts by itself after `coolMinutes`, unless `keep` is on. Defaulted, so an older settings
   * file still loads.
   */
  spend: z
    .object({
      alarm: z
        .object({
          windowPct: z.number().positive().default(10),
          minutes: z.number().positive().default(15),
          roleUsdPerHour: z.number().positive().default(15),
          coolMinutes: z.number().min(0).default(30),
          keep: z.boolean().default(false),
        })
        .default({ windowPct: 10, minutes: 15, roleUsdPerHour: 15, coolMinutes: 30, keep: false }),
    })
    .default({ alarm: { windowPct: 10, minutes: 15, roleUsdPerHour: 15, coolMinutes: 30, keep: false } }),
  /**
   * Widening a card's write scope. A path inside the repository that matches no protected pattern and no running
   * card's write scope is granted at once; anything else is decided by the judge.
   */
  scope: z.object({
    /** Glob patterns (repository-relative) no fang adds to its write scope without the judge. */
    protected: z.array(z.string().trim().min(1)),
    /** project slug -> protected patterns added for that project. */
    projects: z.record(z.string(), z.array(z.string().trim().min(1))),
  }),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** A deep-partial override as stored in boros-settings/settings.yaml. */
export type SettingsOverride = { [K in keyof Settings]?: unknown };
