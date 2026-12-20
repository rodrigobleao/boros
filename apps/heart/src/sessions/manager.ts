import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AttemptState,
  CellResolution,
  ChatMessage,
  ChatMode,
  Effort,
  ModelOverride,
  Risk,
  Role,
  RuntimeId,
  SessionInfo,
  SessionKind,
  SessionState,
  Tier,
} from "@boros/shared";
import { chainFor, EXECUTOR_ROLES, supportsEffort, TIERS } from "@boros/shared";
import { z } from "zod";
import { Archive, archiveIn, type Filed } from "../archive/archive";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import { inspects, rescueHistoryTools, rescueRound } from "../inspector/registry";
import type { InspectorTool } from "../inspector/types";
import { processPaths, statusIn, storesIn } from "../paths";
import {
  type ResolvedRole,
  type ReviewAuthor,
  resolveCell,
  reviewRuleFor,
  skippedText,
  toResolved,
} from "../routing/resolve";
import {
  type AgentEvent,
  type AgentSession,
  AVAILABILITY_CAUSES,
  type AvailabilityCause,
  type ModelTurnUsage,
  type PermissionLevel,
  type RuntimeAdapter,
  type SessionSupervisor,
} from "../runtimes/types";
import { buildPolicy, type SandboxPolicy, type StatePaths } from "../sandbox/policy";
import type { ApiKeyGate } from "../secrets/proxy";
import type { SettingsStore } from "../settings/store";
import {
  type Escalation,
  isSupervised,
  type SessionSupervision,
  type SessionWait,
  type TurnHost,
} from "../supervision/sessions";
import { maskSecrets } from "../transcripts/mask";
import { type CallContext, type CallOutcome, type Phase, UsageLedger } from "../usage/ledger";
import { type ModelPerformance, modelPerformance } from "../usage-metrics";
import { availabilityCause, Cooldowns, type Unavailable } from "./availability";
import { ChatStore } from "./chats";
import { PromptSizes, promptParts } from "./prompt-size";
import { withQuestions } from "./protocol";
import { DeferredAgent, StartLimiter } from "./start-limiter";

/** The id under which a card's pinned model rests after an availability failure. */
const pinId = (pin: ModelOverride) => `pin:${pin.runtime}:${pin.model}`;

export interface StartSession {
  project: string | null;
  kind: SessionKind;
  role: Role;
  risk: Risk | null;
  title: string;
  cardId: string | null;
  cwd: string;
  level: PermissionLevel;
  instructions: string;
  readDirs: string[];
  skillDirs: string[];
  extraDomains?: string[];
  extraCommands?: string[];
  allowWebSearch: boolean;
  /** Folders this session must not read on top of the usual ones (an eval case's source repository, ADR 0034). */
  hiddenDirs?: string[];
  override?: { runtime: RuntimeId; tier: Tier };
  /**
   * The instructions without the conversation a chat's head was seeded with (`withConversation`): a head that moves to
   * another AI after a quota refusal (boros#1285) is seeded again from its chat's messages. Absent: `instructions`.
   */
  baseInstructions?: string;
  /**
   * The model the user pinned for the card (UI-50): the session starts on it instead of the routing matrix's pick.
   * When its runtime is off or not installed here, or the AI is resting, the matrix decides and the session's log says so.
   */
  modelOverride?: ModelOverride;
  /** A review: prefer an AI of another family than this one, the author's, when its row alternates (ADR 0056). */
  avoidFamily?: string | null;
  /** A review: the AI whose work it reviews, which the review rules (`routing.reviewRules`, #1280) match on. */
  author?: ReviewAuthor | null;
  resume?: string;
  /** Start again an existing session (a head chat after a restart or a model switch): same id, same history. */
  id?: string;
  /**
   * False: none of boros's inspector tools, even for a kind that has them (a scope narrowing answers from what its
   * question quotes, FIX-234).
   */
  inspector?: false;
}

export interface TurnResult {
  text: string;
  isError: boolean;
  costUsd: number;
  tokens: number;
  /**
   * Set when the runtime refused the turn because one of its quota windows is used up. `runtime`: the runtime that
   * refused, when a head chat moved along its chain during the turn (boros#1285) and it is not the one it started on.
   */
  quota?: { window: "session" | "weekly"; resetsAt: string | null; runtime?: RuntimeId } | null;
  /**
   * Set when the session was started to resume a runtime session and the runtime refused it (the session is gone,
   * or belongs to another runtime): nothing of the turn ran. Start a fresh session instead.
   */
  resumeRefused?: boolean;
  /**
   * Set when the turn failed for availability (a rate-limit rejection, a failed login, an unreachable runtime, an
   * overflowing context), not on its merits: the work may move to the next AI of the list (failOver).
   */
  unavailable?: Unavailable | null;
  /**
   * Set when the session supervision gave the attempt up (HEART-122): it stalled past its ladder or reached its cap
   * twice. The caller escalates (a card's run stops blocked).
   */
  escalated?: Escalation | null;
}

/** Which AI of the list a session runs on, kept after it ends (a review avoids its author's family). */
const SessionRoute = z.object({
  ai: z.string(),
  family: z.string(),
  runtime: z.string(),
  model: z.string(),
  sameFamily: z.boolean(),
});
export type SessionRoute = z.infer<typeof SessionRoute>;

/** A session moved to another AI after an availability failure. */
export interface FailOver {
  from: SessionRoute;
  to: SessionRoute;
  cause: AvailabilityCause;
  /** Until when the AI that failed rests. */
  until: Date;
}

/** An AI that began to rest because its runtime does not open, waiting to be told to the user once. */
export interface RestNotice {
  /** The project of the session that found it out (its page is the notification's link); null or absent for none. */
  project?: string | null;
  ai: string;
  runtime: string;
  model: string;
  until: Date;
  /** The runtime's own words (its stderr), or why it was passed over. */
  detail: string;
}

/** How many of a chat's last messages seed a head started again on it (a restart, a model switch, a fail-over). */
export const SEED_MESSAGES = 30;

/** A head's instructions seeded with its chat's conversation so far, when there is one. */
export function withConversation(instructions: string, seed: string | undefined): string {
  return seed ? `${instructions}\n\n---\n\n## Conversation so far\n${seed}` : instructions;
}

/**
 * The message a head gets when it carries on a turn another AI started and was refused for quota mid-way (boros#1285):
 * the tool calls that turn already made, whose effects stand, then the message it was answering.
 */
export function carriedTurn(done: string[], text: string): string {
  if (done.length === 0) return text;
  return [
    "[boros: the AI that started this turn ran out of quota in the middle of it. It had already made these tool calls; their effects stand, so never make an action call listed here again (boros refuses a repeat):]",
    ...done.map((d) => `- ${d}`),
    "",
    "---",
    "",
    text,
  ].join("\n");
}

/** Who started a turn: the user's own message, or the heart (a detector, a command's report, an interview). */
export type TurnSource = "user" | "heart";

interface Live {
  info: SessionInfo;
  agent: AgentSession;
  spec: StartSession;
  runtimeSessionId: string | null;
  waiters: Array<(r: TurnResult) => void>;
  buffer: string;
  tokens: number;
  /** Whether the session's first model call was seen in this process (its input tokens are kept once, HEART-179). */
  firstCallSeen?: boolean;
  /** Loop detection: the last tool call and how many times in a row it repeated. */
  lastTool: string;
  repeats: number;
  /** After a loop stop, the interrupted turn's own result must not answer the next waiter. */
  swallowResult: boolean;
  /** The quota window that refused the current turn, if any (vendor-neutral, from the runtime's rate_limit). */
  quota: { window: "session" | "weekly"; resetsAt: string | null } | null;
  requestModel: string;
  requestEffort: Effort | null;
  /** What the session cost before this runtime session, which counts its own total from zero. */
  priorCostUsd: number;
  /** Set when the work changed since the session started (a fang fixing review findings). */
  phase: Phase | null;
  /** Ledger rows of the turn in progress. */
  calls: number[];
  /**
   * True while a session started with `resume` has not shown the runtime accepted it: a failure before its first
   * text, tool call or answered turn is the runtime refusing the resume.
   */
  resuming: boolean;
  /** The AI of the list the session runs on; null for a model chosen by hand (a head chat's model switch). */
  route: ResolvedRole | null;
  /** Why the current turn failed for availability, other than a rate-limit rejection (that is `quota`). */
  unavailable: AvailabilityCause | null;
  /** The runtime's own words for that failure (its stderr), when its adapter gave them. */
  unavailableText?: string | undefined;
  /**
   * On an `apiKey` AI, until its key is known to be stored: resolves with why it cannot be used (no key, no proxy), or
   * null. Messages wait for it, so a missing key fails the turn for availability before the runtime runs.
   */
  keyCheck: Promise<string | null> | null;
  /** Run by the session supervisor: it outlives the heart, and is lost if the supervisor goes away. */
  supervised: boolean;
  /** Left to the next heart: this one handles none of its output any more. */
  detached: boolean;
  /** Admitted by the start limiter (HEART-167): its runtime started, or starts with its first message. */
  admitted: boolean;
  /** Resolves once the start limiter admits the session; null when it was admitted at once. */
  admission: Promise<void> | null;
  /** A chat between turns: it waits for the user and does not count toward `sessions.maxConcurrent`. */
  idle: boolean;
  /** The tool calls of the turn in progress, as recorded: a head that fails over mid-turn is told them (boros#1285). */
  turnTools: string[];
}

/** Why an AI rests (kv key prefix), next to its cooldown. */
const REST_CAUSE = "ai-rest-cause:";

/** What the heart keeps of a supervised session to attach to it again after a restart. */
interface SupervisedRecord {
  spec: StartSession;
  model: string;
  effort: Effort | null;
  priorCostUsd: number;
  /** The AI of the list it runs on; absent in records from before the AI list. */
  route?: ResolvedRole | null;
}

/** A session that outlived a heart restart, attached to again. */
export interface Reattached {
  info: SessionInfo;
  /** The turn that was running when the heart stopped; its result is the next one the session gives. */
  turn: Promise<TurnResult> | null;
}

/** Sessions archived and pruned at once (HEART-162). */
const PRUNE_BATCH = 200;

/** The id a transcript line's message carries, or "" for a line that is not one. */
function messageId(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null && "id" in parsed && typeof parsed.id === "string"
      ? parsed.id
      : "";
  } catch {
    // Not JSON (a line cut short): kept as it is in the archive.
    return "";
  }
}

const supervisedKey = (id: string) => `supervised:${id}`;
const lostKey = (id: string) => `session-lost:${id}`;

/** What a session's work is, unless the heart says otherwise. A head's chat about a card is its interview. */
/** The role a session of a kind plays when its stored row has none. */
const ROLE_OF: Record<SessionKind, Role> = {
  head: "head",
  global: "head",
  fang: "fang",
  chew: "chew",
  rescue: "rescue",
  research: "planning",
  judge: "judge",
};

const PHASE_OF: Record<SessionKind, Phase> = {
  head: "plan",
  global: "plan",
  fang: "implement",
  chew: "review",
  rescue: "fix",
  research: "research",
  judge: "judge",
};

export interface UsageSink {
  onRateLimit(runtime: RuntimeId, e: Extract<AgentEvent, { type: "rate_limit" }>): void;
  /** The runtime's windows as they stand now (used percentages): a head never fails over to a used-up one. */
  get?(runtime: RuntimeId): {
    session: { usedPct: number | null };
    weekly: { usedPct: number | null };
  };
}

/**
 * Starts agent sessions on any runtime, persists every message, tracks cost, streams to the UI, and lets the
 * heart await the result of a turn. Transcripts are masked and kept for the configured retention only.
 */
export class SessionManager {
  private live = new Map<string, Live>();
  /** Sessions whose runtime refused to resume before anything was sent to them: their next send says so. */
  private refused = new Set<string>();
  /** Who started each turn in progress, by the waiter of its result (HEART-133). */
  private turnStarters = new WeakMap<(r: TurnResult) => void, TurnSource>();
  /** Who started the turn of each session that last gave its result. */
  private turnsEnded = new Map<string, TurnSource>();
  /** Each session's current turn: a new message starts one, a head's fail-over carries it to another AI. */
  private turnKeys = new Map<string, { key: number; carried: boolean }>();
  /** The project's head chats (ADR 0027). */
  readonly chats: ChatStore;
  /** Every model call of every session, with its cost. */
  readonly ledger: UsageLedger;
  /** AIs of the list resting after an availability failure. */
  readonly cooldowns: Cooldowns;
  /** Admits every new session (HEART-167): `sessions.startsPerMinute` and `sessions.maxConcurrent`. */
  readonly limiter: StartLimiter;
  /** Where transcripts and messages past the retention go before they are deleted (HEART-162). */
  readonly archive: Archive;
  /** The size of each session's fixed prompt, part by part (HEART-179). */
  readonly promptSizes: PromptSizes;

  constructor(
    private readonly deps: {
      db: Db;
      hub: Hub;
      settings: SettingsStore;
      adapters: Partial<Record<RuntimeId, RuntimeAdapter>>;
      transcriptsDir: string;
      /** boros's own files no session may read: the heart's own paths. Default: this process's (processPaths). */
      state?: StatePaths;
      usage: UsageSink;
      isolated: (runtime: RuntimeId) => boolean;
      brainVersion: string;
      /** Where each session gets its own temporary folder (principle 9). Default: `tmp` in the state folder. */
      tempRoot?: string;
      /** Problems that need no action (a temporary folder left to the janitor). */
      warn?: (message: string) => void;
      /** Problems of the heart itself (a price table the provider disagrees with). */
      problem?: (error: Error) => void;
      /**
       * The inspector tools for a session of this project (ADR 0049); only heads, the judge and rescue get them. Heads
       * also get action tools (HEART-133), bound to the session.
       */
      inspector?: (project: string | null, session: { id: string; kind: SessionKind }) => InspectorTool[];
      /** The heart's API-key proxy (HEART-57): sessions on `apiKey` AIs get its URL and a token of their own. */
      apiKeys?: ApiKeyGate;
      /**
       * Runs the sessions outside the heart (ADR 0058). Absent, sessions run in the heart's process and end with it.
       */
      supervisor?: SessionSupervisor;
      /** A session was lost: its supervisor went away while it ran. */
      lost?: (info: SessionInfo, why: string) => void;
      /** Supervises the turns of fangs, chews and judges (HEART-122). Absent, turns are not supervised. */
      supervision?: SessionSupervision;
      /**
       * Where transcripts and messages past the retention go before they are deleted (HEART-162). Default: the
       * archive of the state folder, on when `archive.enabled`, reporting failures as problems.
       */
      archive?: Archive;
      now?: () => Date;
    },
  ) {
    deps.supervisor?.onLost(() => {
      for (const live of [...this.live.values()])
        if (live.supervised) this.markLost(live.info.id, "the session supervisor stopped");
    });
    this.archive =
      deps.archive ??
      new Archive({
        dir: archiveIn(dirname(deps.transcriptsDir)),
        enabled: () => deps.settings.get().archive.enabled,
        report: (e) => (deps.problem ? deps.problem(e) : deps.warn?.(e.message)),
        now: deps.now,
      });
    this.chats = new ChatStore(deps.db, () => this.now());
    this.promptSizes = new PromptSizes(deps.db, () => this.clock());
    this.cooldowns = new Cooldowns(deps.db, () => this.clock());
    this.ledger = new UsageLedger({
      db: deps.db,
      problem: deps.problem,
      warn: deps.warn,
      now: deps.now,
    });
    this.limiter = new StartLimiter({
      limits: () => deps.settings.get().sessions,
      busy: () => this.busy(),
      now: () => this.clock(),
    });
  }

  /**
   * Sessions that are not fangs working now, for the start limiter: every admitted one until it ends, except chats
   * (heads, the global chat) between turns, which only wait for the user.
   */
  private busy(): number {
    let n = 0;
    for (const live of this.live.values())
      if (live.admitted && live.info.kind !== "fang" && !(isChat(live.info.kind) && live.idle)) n++;
    return n;
  }

  /** The folder under which every session has its temporary folder, named after the session's id. */
  get tempRoot(): string {
    return this.deps.tempRoot ?? tempIn(dirname(this.deps.transcriptsDir));
  }

  /** Ids of the sessions running in this process: their temporary folders are in use. */
  liveIds(): ReadonlySet<string> {
    return new Set(this.live.keys());
  }

  private clock(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  /**
   * Cards (`project/card`) a live session works on. After a restart, a fang that outlived the heart keeps working
   * in its card's worktree while the card is not running in this process: its folders are still in use.
   */
  liveCards(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const { info } of this.live.values())
      if (info.project && info.cardId) out.add(`${info.project}/${info.cardId}`);
    return out;
  }

  private now(): string {
    return this.clock().toISOString();
  }

  /** The routing matrix's cell for a session, resolved now (ADR 0056): its pick and why earlier links were skipped. */
  private cellFor(spec: StartSession): CellResolution {
    return resolveCell(this.deps.settings.get(), spec.role, spec.risk, {
      isolated: this.deps.isolated,
      installed: (runtime) => this.deps.adapters[runtime] !== undefined,
      cooling: (e) => this.cooldowns.cooling(e.id),
      restingUntil: (e) => this.cooldowns.until(e.id),
      avoidFamily: spec.avoidFamily ?? null,
      author: spec.author ?? null,
    });
  }

  /**
   * The card's pinned model (UI-50) as a session starts on it: usable when its runtime is on, installed here and (for
   * an executor) isolated, and no catalogue AI of that model rests. Otherwise a note says why the matrix decides.
   */
  private pinnedModel(spec: StartSession): {
    usable: boolean;
    chosen: ResolvedRole;
    note: string | null;
  } | null {
    const pin = spec.modelOverride;
    if (!pin) return null;
    const settings = this.deps.settings.get();
    const config = settings.runtimes[pin.runtime];
    const effort = pin.effort && supportsEffort(pin.runtime) ? pin.effort : null;
    // The pinned model rests under its own id, so a failure of it sends the work to the matrix (failOver).
    const ai = pinId(pin);
    const chosen: ResolvedRole = {
      ai,
      family:
        settings.ais.find((e) => e.runtime === pin.runtime && e.model === pin.model)?.family ?? pin.runtime,
      runtime: pin.runtime,
      tier: TIERS.find((t) => config.tiers[t] === pin.model) ?? "standard",
      model: pin.model,
      effort,
      sameFamily: false,
    };
    let why: string | null = null;
    if (!config.enabled) why = `the ${pin.runtime} runtime is off`;
    else if (!this.deps.adapters[pin.runtime]) why = `${pin.runtime} is not installed on this Mac`;
    else if (EXECUTOR_ROLES.includes(spec.role) && !(this.deps.isolated ?? (() => true))(pin.runtime))
      why = `${pin.runtime} has not passed the isolation test`;
    else if (
      this.cooldowns.cooling(ai) ||
      settings.ais.some(
        (e) => e.runtime === pin.runtime && e.model === pin.model && this.cooldowns.cooling(e.id),
      )
    )
      why = `${pin.model} rests after an availability failure`;
    // A pin that takes the work wins over a review rule that matches too: the session's log says so (#1280).
    const rule = why === null ? reviewRuleFor(settings, spec.role, spec.risk, spec.author ?? null) : null;
    return {
      usable: why === null,
      chosen,
      note: why
        ? `The card pins \`${pin.model}\` on ${pin.runtime}, which cannot take it (${why}): the routing matrix decides.`
        : rule
          ? `The model override \`${pin.model}\` on ${pin.runtime} wins over review rule "${rule.name}".`
          : null,
    };
  }

  /** The AI of the matrix for a session: the first usable link of its chain that is not resting. */
  private routeFor(spec: StartSession): ResolvedRole {
    return toResolved(this.deps.settings.get(), this.cellFor(spec));
  }

  /** Rest an AI that failed for availability, with every entry of the same model on the same runtime. */
  private rest(
    route: Pick<ResolvedRole, "ai" | "runtime" | "model">,
    until: Date,
    cause: AvailabilityCause,
  ): void {
    // A model pinned by a card is not in the catalogue: it rests under its own id.
    this.cooldowns.rest(route.ai, until);
    this.deps.db.kvSet(`${REST_CAUSE}${route.ai}`, cause);
    for (const e of this.deps.settings.get().ais)
      if (e.id === route.ai || (e.runtime === route.runtime && e.model === route.model)) {
        this.cooldowns.rest(e.id, until);
        this.deps.db.kvSet(`${REST_CAUSE}${e.id}`, cause);
      }
  }

  private readonly restNotices: RestNotice[] = [];
  /** AIs whose runtime is not installed here that were told already: told once while the heart runs, not every rest. */
  private readonly toldUninstalled = new Set<string>();

  /** The AIs that began to rest since the last call because their runtime does not open: each is told once. */
  takeRestNotices(): RestNotice[] {
    return this.restNotices.splice(0);
  }

  /** Why an AI rests now (a failed login shows on its runtime on the AI page); null when it does not rest. */
  restCause(id: string): AvailabilityCause | null {
    if (!this.cooldowns.cooling(id)) return null;
    const cause = this.deps.db.kvGet(`${REST_CAUSE}${id}`);
    return AVAILABILITY_CAUSES.find((c) => c === cause) ?? null;
  }

  /** Until when an AI that failed rests: its provider's reset time, or the settings' default when unknown. */
  private restUntil(resetsAt: string | null): Date {
    const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    if (Number.isFinite(reset) && reset > this.clock().getTime()) return new Date(reset);
    return new Date(this.clock().getTime() + this.deps.settings.get().routing.cooldownMinutes * 60_000);
  }

  /** The first usable AI that is awake and installed here; null when every usable one rests. */
  private awakeRoute(spec: StartSession): ResolvedRole | null {
    let route: ResolvedRole;
    try {
      route = this.routeFor(spec);
    } catch {
      // No usable AI at all (the settings changed meanwhile).
      return null;
    }
    return this.cooldowns.cooling(route.ai) ? null : route;
  }

  /**
   * AIs the cell passed over because their runtime is not installed here rest like any unreachable AI. Each is told
   * once while the heart runs: its runtime stays missing until the user installs it, so every later rest is no news.
   */
  private restUninstalled(cell: CellResolution, project: string | null): void {
    const settings = this.deps.settings.get();
    for (const link of cell.chain) {
      if (link.state !== "skipped" || !link.rules.some((r) => r.rule === "not_installed")) continue;
      const entry = settings.ais.find((e) => e.id === link.ai);
      if (entry && !this.cooldowns.cooling(entry.id)) {
        const until = this.restUntil(null);
        this.rest({ ai: entry.id, runtime: entry.runtime, model: entry.model }, until, "unreachable");
        if (this.toldUninstalled.has(entry.id)) continue;
        this.toldUninstalled.add(entry.id);
        this.restNotices.push({
          project,
          ai: entry.id,
          runtime: entry.runtime,
          model: entry.model,
          until,
          detail: `${entry.runtime} is not installed here`,
        });
      }
    }
  }

  /** The session's log line when its cell's first link did not take the work: who did, and why the others did not. */
  private routingNote(cell: CellResolution): string | null {
    const skipped = skippedText(cell);
    const rule = cell.rule;
    if (skipped.length === 0 && !cell.waits && !rule) return null;
    const source = rule?.applied
      ? `review rule "${rule.name}", which prefers ${rule.prefers}`
      : cell.source === "cell"
        ? "its cell"
        : "the row default";
    const where = `${cell.role}${cell.risk ? ` at ${cell.risk} risk` : ""} (${source})`;
    const parts = [`Routing ${where}: \`${cell.pick}\` takes this.`];
    if (rule && !rule.applied)
      parts.unshift(
        `Review rule "${rule.name}" prefers ${rule.prefers}, but ${rule.fallback}: the next reviewer in the chain takes it.`,
      );
    if (skipped.length > 0) parts.push(`Skipped: ${skipped.join(", ")}.`);
    if (cell.waits) parts.push("Every usable AI rests: the work waits on this one.");
    return parts.join(" ");
  }

  /**
   * Start a session. It goes through the start limiter (HEART-167): when the limits allow it the runtime starts now;
   * otherwise the session exists at once, its messages wait, and its runtime starts once the limiter admits it.
   */
  start(spec: StartSession): SessionInfo {
    return this.open(spec, false);
  }

  /**
   * The tools of boros's a session gets, every time its runtime starts (a start, a move to another AI, a re-attach
   * after a restart): the inspector's for the kinds that have it (ADR 0049), and for a card's rescue round only the
   * history tool of its own card (#1281). Undefined: none.
   */
  private toolsOf(spec: StartSession, id: string): InspectorTool[] | undefined {
    if (spec.inspector === false) return undefined;
    if (rescueRound(spec)) {
      const tools = spec.cardId
        ? rescueHistoryTools({ db: this.deps.db, project: spec.project }, spec.cardId)
        : [];
      return tools.length > 0 ? tools : undefined;
    }
    return inspects(spec.kind) && this.deps.inspector
      ? this.deps.inspector(spec.project, { id, kind: spec.kind })
      : undefined;
  }

  /**
   * `readmit`: the same session again (a fail-over, a resume in place), which keeps its admission. `forced`: the AI it
   * runs on, already chosen (a head's fail-over after a quota refusal).
   */
  private open(spec: StartSession, readmit: boolean, forced?: ResolvedRole): SessionInfo {
    const settings = this.deps.settings.get();
    const pinned = spec.override || forced ? null : this.pinnedModel(spec);
    const cell = spec.override || forced || pinned?.usable ? null : this.cellFor(spec);
    if (cell) this.restUninstalled(cell, spec.project);
    const route = forced ?? (cell ? toResolved(settings, cell) : pinned?.usable ? pinned.chosen : null);
    // A switch to another runtime or tier picks that tier's model at the runtime's default effort.
    const chosen = spec.override
      ? {
          ...spec.override,
          model: settings.runtimes[spec.override.runtime].tiers[spec.override.tier],
          effort: null,
        }
      : route;
    if (!chosen) throw new Error(`no AI for role "${spec.role}"`);
    const { runtime, model, effort } = chosen;
    const adapter = this.deps.adapters[runtime];
    if (!adapter) throw new Error(`runtime "${runtime}" is not available`);

    const info: SessionInfo = {
      id: spec.id ?? randomUUID(),
      project: spec.project,
      kind: spec.kind,
      state: "waiting_user", // becomes "running" on the first send
      title: spec.title,
      cardId: spec.cardId,
      runtime,
      tier: chosen.tier,
      role: spec.role,
      costUsd: 0,
      startedAt: this.now(),
      endedAt: null,
    };
    const sandbox = buildPolicy({
      settings,
      runtime,
      level: spec.level,
      project: spec.project,
      state: this.deps.state ?? processPaths(),
      // Transcripts, caches and status files are siblings in the state folder.
      storesDir: storesIn(dirname(this.deps.transcriptsDir)),
      hiddenDirs: [
        ...hiddenStatus(statusIn(dirname(this.deps.transcriptsDir)), spec),
        ...(spec.hiddenDirs ?? []),
      ],
      workDir: spec.cwd,
      readDirs: spec.readDirs,
      extraDomains: spec.extraDomains,
      extraCommands: spec.extraCommands,
      allowWebSearch: spec.allowWebSearch,
      tempDir: join(this.tempRoot, info.id),
    });
    const keyCheck = route ? this.grantKey(info.id, route.ai, sandbox) : null;
    const tools = this.toolsOf(spec, info.id);
    const options = {
      cwd: spec.cwd,
      model,
      ...(effort ? { effort } : {}),
      level: spec.level,
      instructions: spec.instructions,
      readDirs: spec.readDirs,
      skillDirs: spec.skillDirs,
      sandbox,
      ...(spec.resume ? { resume: spec.resume } : {}),
      allowWebSearch: spec.allowWebSearch,
      ...(tools ? { inspector: tools } : {}),
    };
    // Inspector tools still run in the heart's process: the supervisor relays the agent's calls to the attached heart.
    const supervisor = this.deps.supervisor;
    const launch = () => (supervisor ? supervisor.start(info.id, runtime, options) : adapter.start(options));
    const now = readmit || this.limiter.tryNow(spec.kind);
    let admitted: () => void = () => {};
    const admission = now
      ? null
      : new Promise<void>((resolve) => {
          admitted = resolve;
        });
    let cancel: () => void = () => {};
    const deferred = now ? null : new DeferredAgent(() => cancel());
    const agent = deferred ?? launch();
    const live: Live = {
      info,
      agent,
      spec,
      runtimeSessionId: null,
      waiters: [],
      buffer: "",
      tokens: 0,
      lastTool: "",
      repeats: 0,
      swallowResult: false,
      quota: null,
      requestModel: model,
      requestEffort: effort,
      priorCostUsd: 0,
      phase: null,
      calls: [],
      resuming: spec.resume !== undefined,
      route,
      unavailable: null,
      keyCheck,
      supervised: supervisor !== undefined,
      detached: false,
      admitted: now,
      admission,
      idle: false,
      turnTools: [],
    };
    if (route) this.keepRoute(info.id, route);
    this.refused.delete(info.id);
    this.live.set(info.id, live);
    const note =
      [pinned?.note ?? null, cell ? this.routingNote(cell) : null].filter((n) => n !== null).join(" ") ||
      null;
    const previous = spec.id ? this.load(spec.id) : undefined;
    if (previous) {
      // The same session again: its history stays, its cost and start carry on.
      info.costUsd = previous.costUsd;
      // A resumed runtime session carries its earlier total itself.
      if (!spec.resume) live.priorCostUsd = previous.costUsd;
      info.startedAt = previous.startedAt;
      this.deps.db.run(
        "UPDATE sessions SET state = ?, title = ?, runtime = ?, tier = ?, role = ?, ended_at = NULL WHERE id = ?",
        info.state,
        info.title,
        info.runtime,
        info.tier,
        info.role,
        info.id,
      );
    } else {
      this.deps.db.run(
        `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, cost_usd, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        info.id,
        info.project,
        info.kind,
        info.state,
        info.title,
        info.cardId,
        info.runtime,
        info.tier,
        info.role,
        info.startedAt,
      );
    }
    if (!readmit && !previous) this.measurePrompt(info, spec, options.inspector ?? []);
    // A supervised session the supervisor runs: kept once its runtime starts, so a restart attaches to it again.
    const supervise = () => {
      if (!live.supervised) return;
      const record: SupervisedRecord = { spec, model, effort, priorCostUsd: live.priorCostUsd, route };
      this.deps.db.kvSet(supervisedKey(info.id), JSON.stringify(record));
    };
    if (now) supervise();
    this.deps.db.run("DELETE FROM kv WHERE key = ?", lostKey(info.id));
    this.publishSession(info);
    // Recorded after the session row exists: the card's log says why the work did not go to the first link.
    if (note) this.record(info.id, "system", note);
    if (deferred) {
      const { startsPerMinute, maxConcurrent } = settings.sessions;
      this.record(
        info.id,
        "system",
        `Waiting to start: at most ${startsPerMinute} sessions start per minute and ${maxConcurrent} sessions that are not fangs work at once. It starts by itself, in its turn.`,
      );
      cancel = this.limiter.admit(
        { id: info.id, kind: spec.kind, project: spec.project, title: spec.title },
        () => {
          admitted();
          if (deferred.cancelled || this.live.get(info.id) !== live) return;
          live.admitted = true;
          live.admission = null;
          deferred.bind(launch);
          supervise();
        },
      );
    }
    void this.pump(live);
    return info;
  }

  /**
   * Record the approximate size of each part of the session's fixed prompt the heart controls (HEART-179). Measuring
   * never stops a session: a failure is reported and the session goes on.
   */
  private measurePrompt(info: SessionInfo, spec: StartSession, tools: InspectorTool[]): void {
    try {
      const parts = promptParts({
        instructions: spec.instructions,
        cwd: spec.cwd,
        skillDirs: spec.skillDirs,
        tools,
      });
      this.promptSizes.record(
        { id: info.id, project: info.project, kind: info.kind, role: info.role },
        parts,
      );
    } catch (e) {
      this.deps.warn?.(
        `could not measure the prompt of session ${info.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * A session on an `apiKey` AI: its runtime gets the key proxy's URL and a token of its own in the variables its
   * endpoint names, never the key. Returns the check its messages wait for; null for other AIs.
   */
  private grantKey(sessionId: string, aiId: string, sandbox: SandboxPolicy): Promise<string | null> | null {
    const entry = this.deps.settings.get().ais.find((e) => e.id === aiId);
    if (entry?.authKind !== "apiKey") return null;
    const { endpoint } = entry;
    const proxy = this.deps.apiKeys;
    if (!endpoint) return Promise.resolve(`${aiId} is an apiKey AI without an endpoint`);
    if (!proxy) return Promise.resolve("this heart has no API key proxy");
    try {
      const grant = proxy.issue(sessionId, entry.id, endpoint);
      sandbox.env[endpoint.urlEnv] = grant.url;
      sandbox.env[endpoint.tokenEnv] = grant.token;
    } catch (e) {
      return Promise.resolve(e instanceof Error ? e.message : String(e));
    }
    return proxy.hasKey(entry.id).then(
      (has) => (has ? null : `no API key for ${entry.id} in the Keychain: run \`boros key set ${entry.id}\``),
      (e: unknown) => `the Keychain could not be read: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  /** Whether the provider refused the session's key (or it was missing) since the last turn ended. */
  private keyRejected(live: Live): boolean {
    return this.deps.apiKeys?.takeRejected(live.info.id) ?? false;
  }

  private keepRoute(id: string, r: ResolvedRole): void {
    const kept: SessionRoute = {
      ai: r.ai,
      family: r.family,
      runtime: r.runtime,
      model: r.model,
      sameFamily: r.sameFamily,
    };
    this.deps.db.kvSet(`session-ai:${id}`, JSON.stringify(kept));
  }

  /** The AI of the list a session runs (or ran) on; null for a model chosen by hand or an unknown session. */
  route(id: string): SessionRoute | null {
    const value = this.deps.db.kvGet(`session-ai:${id}`);
    if (!value) return null;
    try {
      const parsed = SessionRoute.safeParse(JSON.parse(value));
      return parsed.success ? parsed.data : null;
    } catch {
      // Unreadable: the session's AI is unknown, as for a session from before the AI list.
      return null;
    }
  }

  /**
   * After a heart restart: attach again to every session the supervisor still runs, receiving the output the previous
   * heart did not store first. A supervised session the supervisor no longer has is lost, never silently ended; one
   * the supervisor holds but the heart ended is stopped.
   */
  async reattach(): Promise<Reattached[]> {
    const supervisor = this.deps.supervisor;
    if (!supervisor) return [];
    let hosted: Array<{ sessionId: string; ended: boolean }>;
    try {
      hosted = await supervisor.hosted();
    } catch (e) {
      hosted = [];
      this.deps.warn?.(`the session supervisor did not answer: ${String(e)}`);
    }
    const remaining = new Set(hosted.map((h) => h.sessionId));
    const out: Reattached[] = [];
    const rows = this.deps.db.all<SessionRow>("SELECT * FROM sessions WHERE state != 'ended'");
    for (const row of rows) {
      const saved = this.supervisedRecord(row.id);
      if (!saved || this.live.has(row.id)) continue;
      if (!remaining.delete(row.id)) {
        this.markLost(row.id, "the session supervisor no longer runs it");
        continue;
      }
      out.push(this.attachTo(toInfo(row), saved, supervisor));
    }
    for (const id of remaining)
      if (!this.live.has(id))
        await supervisor
          .discard(id)
          .catch((e: unknown) => this.deps.warn?.(`session ${id} was left in the supervisor: ${String(e)}`));
    return out;
  }

  private attachTo(info: SessionInfo, saved: SupervisedRecord, supervisor: SessionSupervisor): Reattached {
    const live: Live = {
      info,
      agent: supervisor.attach(info.id, this.toolsOf(saved.spec, info.id)),
      spec: saved.spec,
      runtimeSessionId:
        this.deps.db.get<{ runtime_session_id: string | null }>(
          "SELECT runtime_session_id FROM sessions WHERE id = ?",
          info.id,
        )?.runtime_session_id ?? null,
      waiters: [],
      buffer: "",
      tokens: 0,
      lastTool: "",
      repeats: 0,
      swallowResult: false,
      quota: null,
      requestModel: saved.model,
      requestEffort: saved.effort,
      priorCostUsd: saved.priorCostUsd,
      phase: null,
      calls: [],
      resuming: false,
      route: saved.route ?? null,
      unavailable: null,
      // Its key grant was the previous heart's: the proxy that issued it went with that heart.
      keyCheck: null,
      supervised: true,
      detached: false,
      // It was running before the restart: never queued again.
      admitted: true,
      admission: null,
      idle: info.state !== "running",
      turnTools: [],
    };
    this.live.set(info.id, live);
    // Its turn went on while no heart listened: whoever handles the session now awaits its result.
    const turn =
      info.state === "running" ? new Promise<TurnResult>((resolve) => live.waiters.push(resolve)) : null;
    this.publishSession(info);
    void this.pump(live);
    return { info, turn };
  }

  private supervisedRecord(id: string): SupervisedRecord | null {
    const raw = this.deps.db.kvGet(supervisedKey(id));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SupervisedRecord;
    } catch {
      return null;
    }
  }

  /**
   * A turn failed for availability: the session's AI rests until `resetsAt` (or `routing.cooldownMinutes`), and when
   * another eligible AI is awake the session starts again on it, under the same id (its history and chat carry on,
   * its runtime session does not). After a quota refusal an AI whose runtime's quota reading shows a used-up window is
   * not eligible either (boros#1298): it rests like the one refused, and the session's log says why it was passed over.
   * Null when the work has nowhere else to go: the caller handles the failure as before.
   */
  failOver(sessionId: string, unavailable: Unavailable): FailOver | null {
    const live = this.live.get(sessionId);
    const from = live?.route;
    if (!live || !from) return null;
    const until = this.restUntil(unavailable.resetsAt);
    const newlyResting = !this.cooldowns.cooling(from.ai);
    this.rest(from, until, unavailable.cause);
    // Only a failure the adapter flagged with its own words is told: a dropped connection is no runtime that fails to open.
    if (newlyResting && unavailable.cause === "unreachable" && unavailable.detail)
      this.restNotices.push({
        project: live.spec.project,
        ai: from.ai,
        runtime: from.runtime,
        model: from.model,
        until,
        detail: unavailable.detail,
      });
    let to = this.awakeRoute(live.spec);
    // Each pass rests one more AI, so the catalogue bounds the loop.
    for (let left = this.deps.settings.get().ais.length; left > 0; left--) {
      if (!to || to.ai === from.ai || unavailable.cause !== "rate_limit" || !this.usedUp(to.runtime)) break;
      this.rest(to, this.restUntil(null), "rate_limit");
      this.record(
        sessionId,
        "system",
        `${to.model} is passed over: ${to.runtime}'s quota reading shows a used-up window.`,
      );
      to = this.awakeRoute(live.spec);
    }
    if (!to || to.ai === from.ai || (unavailable.cause === "rate_limit" && this.usedUp(to.runtime)))
      return null;
    const { resume: _resume, ...spec } = live.spec;
    this.record(
      sessionId,
      "system",
      `${from.model} is unavailable (${unavailable.cause}): continuing on ${to.model}, the next in the chain.`,
    );
    const before = this.route(sessionId);
    const readmit = live.admitted;
    this.end(sessionId);
    this.open({ ...spec, id: sessionId }, readmit);
    const after = this.route(sessionId);
    if (!before || !after) return null;
    return { from: before, to: after, cause: unavailable.cause, until };
  }

  /**
   * A head chat's turn the runtime refused for quota (boros#1285): its AI rests until the window resets, and the chat
   * moves to the next eligible AI of the head's chain, seeded again with the chat's conversation so far. Eligible: in
   * the catalogue, on an enabled and installed runtime that passed the isolation test, whose quota reading shows no
   * used-up window, not resting (an AI already out of quota rests) and not tried yet in this turn (`tried`, as
   * runtime:model). A model the user chose for the chat (`override`) rests like any other and is never picked again.
   * The session's log names the pick and every link passed over with its rule (ADR 0056). Null when no AI is eligible:
   * the chat waits for the reset.
   */
  private quotaFailOver(
    sessionId: string,
    quota: NonNullable<TurnResult["quota"]>,
    pending: string,
    tried: ReadonlySet<string>,
  ): FailOver | null {
    const live = this.live.get(sessionId);
    if (!live) return null;
    const settings = this.deps.settings.get();
    const before = this.route(sessionId);
    const from: SessionRoute = live.route
      ? (before ?? { ...live.route })
      : {
          ai: `chat:${live.info.runtime}:${live.requestModel}`,
          family: live.info.runtime,
          runtime: live.info.runtime,
          model: live.requestModel,
          sameFamily: false,
        };
    const until = this.restUntil(quota.resetsAt);
    this.rest({ ai: from.ai, runtime: live.info.runtime, model: from.model }, until, "rate_limit");
    const cell = this.cellFor({ ...live.spec, avoidFamily: null });
    const skipped: string[] = [];
    let pick: string | null = null;
    for (const link of cell.chain) {
      const why = link.rules.map((r) => r.detail);
      const runtime = link.runtime;
      if (runtime && !this.deps.isolated(runtime)) why.push(`${runtime} has not passed the isolation test`);
      if (runtime && this.usedUp(runtime)) why.push(`${runtime}'s quota reading shows a used-up window`);
      if (tried.has(`${runtime}:${link.model}`)) why.push(`refused this turn for quota`);
      if (why.length === 0) {
        pick = link.ai;
        break;
      }
      skipped.push(`\`${link.ai}\` (${why.join("; ")})`);
    }
    const passed = skipped.length > 0 ? ` Skipped: ${skipped.join(", ")}.` : "";
    if (pick === null) {
      this.record(
        sessionId,
        "system",
        `${from.model} is out of its ${quota.window} quota and no other AI of the chain can take this turn.${passed}`,
      );
      return null;
    }
    const to = toResolved(settings, { ...cell, pick, waits: false, sameFamily: false });
    const { resume: _resume, override: _override, ...spec } = live.spec;
    const base = spec.baseInstructions ?? spec.instructions;
    this.record(
      sessionId,
      "system",
      `${from.model} is out of its ${quota.window} quota: continuing on ${to.model}, the next in the chain, with this chat's conversation (\`${to.ai}\` takes this).${passed}`,
    );
    const seed = this.conversation(sessionId, pending);
    const readmit = live.admitted;
    // Messages queued behind the refused one were never answered: each goes again, to the AI the chat moves to.
    for (const w of live.waiters.splice(0))
      w({
        text: "",
        isError: true,
        costUsd: live.info.costUsd,
        tokens: live.tokens,
        quota: { window: quota.window, resetsAt: quota.resetsAt },
        unavailable: { cause: "rate_limit", resetsAt: quota.resetsAt },
      });
    this.end(sessionId);
    // The chat keeps the title it has now (a user's rename, its automatic title), not the one it started with.
    this.open(
      { ...spec, id: sessionId, title: live.info.title, instructions: withConversation(base, seed) },
      readmit,
      to,
    );
    const after = this.route(sessionId);
    if (!after) return null;
    return { from, to: after, cause: "rate_limit", until };
  }

  /** Whether the runtime's quota reading shows a used-up window now. */
  private usedUp(runtime: RuntimeId): boolean {
    const now = this.deps.usage.get?.(runtime);
    if (!now) return false;
    return [now.session.usedPct, now.weekly.usedPct].some((p) => p !== null && p >= 100);
  }

  /**
   * A chat's last user and assistant messages, to seed a head started again on it, leaving out the message being
   * sent again (`pending`, the last of the user's with that text): it goes as the new head's first turn.
   */
  private conversation(sessionId: string, pending: string): string | undefined {
    const settings = this.deps.settings.get();
    const sent = settings.transcripts.maskSecrets ? maskSecrets(pending) : pending;
    const said = this.messages(sessionId).filter((m) => m.role === "user" || m.role === "assistant");
    const at = said.findLastIndex((m) => m.role === "user" && m.text === sent);
    const kept = at >= 0 ? [...said.slice(0, at), ...said.slice(at + 1)] : said;
    const text = kept
      .slice(-SEED_MESSAGES)
      .map((m) => `${m.role}: ${m.text}`)
      .join("\n");
    return text || undefined;
  }

  /** Whether the session was lost: its supervisor went away while it ran. */
  isLost(id: string): boolean {
    return this.deps.db.kvGet(lostKey(id)) !== null;
  }

  /**
   * A session whose supervisor went away: it ends, marked lost, with a message in its transcript; whoever awaited its
   * turn gets an error saying so.
   */
  private markLost(sessionId: string, why: string): void {
    const live = this.live.get(sessionId);
    const info = live?.info ?? this.load(sessionId);
    if (!info || info.state === "ended") return;
    const message = `Session lost: ${why}. Its output until then is kept above.`;
    this.record(sessionId, "system", message);
    this.deps.db.kvSet(lostKey(sessionId), this.now());
    this.deps.supervision?.ended(sessionId);
    this.deps.db.run("DELETE FROM kv WHERE key = ?", supervisedKey(sessionId));
    if (live) {
      this.live.delete(sessionId);
      if (live.calls.length > 0) this.settle(live, "error");
      for (const w of live.waiters.splice(0))
        w({ text: message, isError: true, costUsd: live.info.costUsd, tokens: live.tokens, quota: null });
    }
    const ended: SessionInfo = { ...info, state: "ended", endedAt: this.now() };
    if (live) live.info = ended;
    this.deps.db.run(
      "UPDATE sessions SET state = 'ended', ended_at = ? WHERE id = ?",
      ended.endedAt,
      sessionId,
    );
    this.publishSession(ended);
    this.removeTemp(sessionId);
    this.deps.lost?.(ended, why);
    if (live) this.limiter.pump();
  }

  get(id: string): SessionInfo | undefined {
    const info = this.live.get(id)?.info ?? this.load(id);
    return info && this.withMode(info);
  }

  /** Who answers a head chat's questions. Every chat starts manual: the user answers. */
  chatMode(id: string): ChatMode {
    return this.deps.db.kvGet(`chat-mode:${id}`) === "autonomous" ? "autonomous" : "manual";
  }

  /** Switch who answers a head chat's questions; the next boros-questions block follows it. */
  setChatMode(id: string, mode: ChatMode): SessionInfo {
    const info = this.get(id);
    if (!info) throw new Error("unknown session");
    if (info.kind !== "head")
      throw new Error("Only a project's boros chat has a mode: cards' questions always go to the judge.");
    this.deps.db.kvSet(`chat-mode:${id}`, mode);
    const updated = this.withMode(info);
    this.publishSession(updated);
    return updated;
  }

  private withMode(info: SessionInfo): SessionInfo {
    if (info.kind !== "head") return info;
    const chat = this.chats.get(info.id)?.info;
    return { ...info, chatMode: this.chatMode(info.id), ...(chat ? { chat } : {}) };
  }

  /** Whether the session's agent is running in this process (a head chat is not after a restart). */
  isLive(id: string): boolean {
    return this.live.has(id);
  }

  /** Change a session's title and tell the apps. */
  setTitle(id: string, title: string): SessionInfo {
    const info = this.get(id);
    if (!info) throw new Error("unknown session");
    this.deps.db.run("UPDATE sessions SET title = ? WHERE id = ?", title, id);
    const live = this.live.get(id);
    if (live) live.info = { ...live.info, title };
    const updated = this.withMode({ ...info, title });
    this.publishSession(updated);
    return updated;
  }

  /** Tell the apps a session changed (a chat archived or renamed). */
  refresh(id: string): SessionInfo | undefined {
    const info = this.get(id);
    if (info) this.publishSession(info);
    return info;
  }

  spec(id: string): StartSession | undefined {
    return this.live.get(id)?.spec;
  }

  list(project: string | null): SessionInfo[] {
    return this.deps.db
      .all<SessionRow>(
        project === null
          ? "SELECT * FROM sessions ORDER BY started_at DESC LIMIT 200"
          : "SELECT * FROM sessions WHERE project = ? ORDER BY started_at DESC LIMIT 200",
        ...(project === null ? [] : [project]),
      )
      .map((r) => this.withMode(toInfo(r)));
  }

  /** The session's last `limit` messages, oldest first, without reading the ones before them. */
  recentMessages(sessionId: string, limit: number): ChatMessage[] {
    const kind = this.get(sessionId)?.kind;
    return this.deps.db
      .all<ChatMessage>(
        "SELECT id, session_id AS sessionId, role, text, at FROM messages WHERE session_id = ? ORDER BY at DESC, rowid DESC LIMIT ?",
        sessionId,
        limit,
      )
      .reverse()
      .map((m) => withQuestions(m, kind));
  }

  /**
   * What a card's status needs from its fang's messages: the system messages and the reports, written at `since` or
   * later, oldest first. Everything else stays unread.
   */
  statusMessages(sessionId: string, since: string): Array<{ role: ChatMessage["role"]; text: string }> {
    return this.deps.db.all<{ role: ChatMessage["role"]; text: string }>(
      `SELECT role, text FROM messages WHERE session_id = ? AND at >= ?
         AND (role = 'system' OR (role = 'assistant' AND instr(text, 'boros-report') > 0))
       ORDER BY at, rowid`,
      sessionId,
      since,
    );
  }

  /** The session's newest message, to tell whether it has anything new; undefined when it has none. */
  lastMessageMark(sessionId: string): { at: string; seq: number } | undefined {
    return this.deps.db.get<{ at: string; seq: number }>(
      "SELECT at, rowid AS seq FROM messages WHERE session_id = ? ORDER BY at DESC, rowid DESC LIMIT 1",
      sessionId,
    );
  }

  messages(sessionId: string): ChatMessage[] {
    const kind = this.get(sessionId)?.kind;
    return this.deps.db
      .all<ChatMessage>(
        "SELECT id, session_id AS sessionId, role, text, at FROM messages WHERE session_id = ? ORDER BY at, rowid",
        sessionId,
      )
      .map((m) => withQuestions(m, kind));
  }

  /**
   * Send a user message; resolves with the agent's result for this turn. `facts` go to the agent before the
   * message without being recorded as part of it (the head's card status).
   */
  send(
    sessionId: string,
    text: string,
    from: "user" | "heart" = "user",
    facts?: string,
  ): Promise<TurnResult> {
    const sentOn = this.live.get(sessionId);
    const turn = this.sendOnce(sessionId, text, from, facts, from);
    const supervision = this.deps.supervision;
    const live = this.live.get(sessionId);
    // A head chat (a project's chats, a card's interview, the global head) moves along its chain on a quota refusal.
    const failingOver = (result: Promise<TurnResult>) =>
      live && (live.info.kind === "head" || live.info.kind === "global")
        ? this.headTurnFailingOver(sessionId, text, from, facts, result, sentOn)
        : result;
    if (!supervision || !live || !isSupervised(live.info.kind, this.chats.get(sessionId)?.info.kind))
      return failingOver(turn);
    const host = this.hostFor(sessionId, facts ? `${facts}\n\n---\n\n${text}` : text, from);
    // Time in the start limiter's queue is not the agent's: its supervision begins once its runtime starts.
    const admission = live.admission;
    if (admission) return failingOver(admission.then(() => supervision.turn(host, turn)));
    return failingOver(supervision.turn(host, turn));
  }

  /**
   * The session's current turn (boros#1285): its number, and whether it was carried to another AI after a quota
   * refusal, so an action the turn already ran is not run again by the AI that carries it on.
   */
  turnKey(sessionId: string): { key: number; carried: boolean } {
    return this.turnKeys.get(sessionId) ?? { key: 0, carried: false };
  }

  /**
   * A head chat's turn, moved along the head's chain while the runtime refuses it for quota (boros#1285): each time,
   * the AI that refused rests and the same message (recorded once) goes to the next eligible one, told which tools the
   * refused turn had already called. Each AI is tried at most once per turn. A refusal that comes from an AI the chat
   * already left (a replay, or a message queued behind the refused one) moves nothing: the message goes to the AI the
   * chat is on now. When no AI is left the last refusal is the turn's result, naming the runtime that gave it, so the
   * chat waits for that runtime's reset as before (FIX-242).
   */
  private async headTurnFailingOver(
    sessionId: string,
    text: string,
    from: "user" | "heart",
    facts: string | undefined,
    first: Promise<TurnResult>,
    sentOn: Live | undefined,
  ): Promise<TurnResult> {
    let turn = await first;
    if (!turn.quota || !sentOn) return turn;
    let on: Live = sentOn;
    const tried = new Set<string>();
    const { chain } = chainFor(this.deps.settings.get().routing.matrix[on.spec.role], on.spec.risk);
    // A safety net only: the tried set already ends the walk within the chain (plus a model chosen by hand).
    for (let attempt = 0; turn.quota && attempt <= chain.length; attempt++) {
      const live = this.live.get(sessionId);
      if (!live) break;
      let message = text;
      if (live === on) {
        tried.add(`${live.info.runtime}:${live.requestModel}`);
        const done = [...on.turnTools];
        if (!this.quotaFailOver(sessionId, turn.quota, text, tried)) break;
        message = carriedTurn(done, text);
      }
      const next = this.live.get(sessionId);
      if (!next) break;
      on = next;
      turn = await this.sendOnce(sessionId, message, from, facts, from, false);
    }
    return turn.quota ? { ...turn, quota: { ...turn.quota, runtime: on.info.runtime } } : turn;
  }

  /**
   * What a supervised session waits for between its turns (HEART-123): the user, or a used-up quota. It reaches the
   * supervision, where a wait never counts toward a stall or the attempt cap.
   */
  waiting(sessionId: string, wait: SessionWait): void {
    this.deps.supervision?.waiting(sessionId, wait);
  }

  /** The supervision's state of the session's attempt (HEART-123); null when it is not supervised. */
  attemptState(sessionId: string): AttemptState | null {
    return this.deps.supervision?.state(sessionId) ?? null;
  }

  /** What the session supervision drives a turn of this session with (HEART-122). */
  private hostFor(sessionId: string, prompt: string, source: TurnSource): TurnHost {
    // Kept for a resume after the runtime's stream ended, which drops the session from the live ones.
    let known = this.live.get(sessionId);
    return {
      sessionId,
      prompt,
      // The supervision's own message goes on with the turn: it is still the turn of whoever started it.
      send: (text) => this.sendOnce(sessionId, text, "heart", undefined, source),
      interrupt: () => this.interrupt(sessionId),
      resume: () => {
        const resumed = this.resumeInPlace(sessionId, known);
        known = this.live.get(sessionId);
        return resumed;
      },
      startFresh: () => {
        const started = this.restartInPlace(sessionId, known, null);
        known = this.live.get(sessionId);
        return started;
      },
      abandon: (escalation) => this.abandon(sessionId, escalation),
      lostWithSupervisor: () => this.isLost(sessionId),
      note: (text) => this.record(sessionId, "system", text),
    };
  }

  /**
   * Start a session again in place after its agent was killed or its process lost (HEART-122): the same heart session
   * (id, history, cost) resumes its runtime session. The old agent's output is no longer handled, and the turns it
   * owed end as errors. False when the session has no runtime session to resume.
   */
  private resumeInPlace(sessionId: string, known: Live | undefined): boolean {
    const live = this.live.get(sessionId);
    const last = live ?? known;
    const runtimeSessionId =
      last?.runtimeSessionId ??
      this.deps.db.get<{ runtime_session_id: string | null }>(
        "SELECT runtime_session_id FROM sessions WHERE id = ?",
        sessionId,
      )?.runtime_session_id ??
      null;
    if (!runtimeSessionId) return false;
    return this.restartInPlace(sessionId, known, runtimeSessionId);
  }

  /**
   * Start the session again under the same id, resuming `runtimeSessionId` or, when null, without a runtime session
   * (FIX-202: the runtime refused to resume it). False when what the session was started with is not known.
   */
  private restartInPlace(
    sessionId: string,
    known: Live | undefined,
    runtimeSessionId: string | null,
  ): boolean {
    const live = this.live.get(sessionId);
    const last = live ?? known;
    const spec = last?.spec;
    if (!spec) return false;
    if (live) {
      live.detached = true;
      this.live.delete(sessionId);
      if (live.calls.length > 0) this.settle(live, "error");
      for (const w of live.waiters.splice(0))
        w({ text: live.buffer, isError: true, costUsd: live.info.costUsd, tokens: live.tokens, quota: null });
      live.agent.close();
      this.deps.apiKeys?.revoke(sessionId);
    }
    const { resume: _resume, id: _id, ...rest } = spec;
    this.open(
      { ...rest, id: sessionId, ...(runtimeSessionId ? { resume: runtimeSessionId } : {}) },
      last?.admitted ?? false,
    );
    return true;
  }

  /** Give a supervised attempt up: every turn its session still owes ends with the escalation (HEART-122). */
  private abandon(sessionId: string, escalation: Escalation): TurnResult {
    const live = this.live.get(sessionId);
    const result: TurnResult = {
      text: `boros gave the attempt up: ${escalation.reason}.`,
      isError: true,
      costUsd: live?.info.costUsd ?? 0,
      tokens: live?.tokens ?? 0,
      quota: null,
      unavailable: null,
      escalated: escalation,
    };
    if (live) {
      // The interrupted turn's own result, if it ever comes, must not answer the session's next turn.
      if (live.waiters.length > 0) live.swallowResult = true;
      for (const w of live.waiters.splice(0)) w(result);
      if (live.info.state === "running") this.setState(live, "waiting_user");
    }
    return result;
  }

  /**
   * Who started a turn of the session (HEART-133): the turn in progress (`running`, what a tool called in it belongs
   * to) or the one that last gave its result (`ended`, what its reply belongs to). Recorded when the turn is sent, so
   * no message kept in the chat meanwhile changes it; null when this process saw no such turn start.
   */
  turnSource(sessionId: string, which: "running" | "ended"): TurnSource | null {
    if (which === "ended") return this.turnsEnded.get(sessionId) ?? null;
    const waiter = this.live.get(sessionId)?.waiters[0];
    return (waiter && this.turnStarters.get(waiter)) ?? null;
  }

  /** One turn of the session, unsupervised. `source`: who started the turn this message belongs to. */
  private sendOnce(
    sessionId: string,
    text: string,
    from: "user" | "heart" = "user",
    facts?: string,
    source: TurnSource = from,
    /** False: the message is already in the chat (the same turn sent again to another AI). */
    recorded = true,
  ): Promise<TurnResult> {
    // Nothing reaches a runtime that refused to resume the session: the caller starts a fresh one.
    if (this.refused.delete(sessionId))
      return Promise.resolve({ text: "", isError: true, costUsd: 0, tokens: 0, resumeRefused: true });
    const live = this.live.get(sessionId);
    if (!live) throw new Error("session is not running");
    if (recorded) this.record(sessionId, from === "user" ? "user" : "system", text);
    const key = this.turnKeys.get(sessionId)?.key ?? 0;
    this.turnKeys.set(sessionId, recorded ? { key: key + 1, carried: false } : { key, carried: true });
    live.turnTools = [];
    live.quota = null;
    live.unavailable = null;
    live.unavailableText = undefined;
    this.deps.apiKeys?.takeRejected(sessionId);
    live.idle = false;
    this.setState(live, "running");
    const done = new Promise<TurnResult>((resolve) => {
      this.turnStarters.set(resolve, source);
      live.waiters.push(resolve);
    });
    const message = facts ? `${facts}\n\n---\n\n${text}` : text;
    const check = live.keyCheck;
    if (!check) live.agent.send(message);
    // Chained on the same check, messages keep their order.
    else
      void check.then((problem) => {
        if (this.live.get(sessionId) !== live) return;
        if (problem === null) {
          live.keyCheck = null;
          live.agent.send(message);
          return;
        }
        // The runtime is never asked: the AI is unavailable (auth) and the work may move to the next one.
        live.unavailable = "auth";
        this.record(sessionId, "system", `error: ${problem}`);
        this.resolve(live, { text: "", isError: true, costUsd: live.info.costUsd, tokens: live.tokens });
      });
    return done;
  }

  /**
   * Keep a message of the user's in the chat without starting a turn: an answer something else was waiting for,
   * which reaches the agent later as part of the heart's message.
   */
  recordReply(sessionId: string, text: string): void {
    this.record(sessionId, "user", text);
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.live.get(sessionId)?.agent.interrupt();
  }

  /** How each (model, role) did over the last 30 days, from the ledger (UI-29). */
  modelPerformance(): ModelPerformance[] {
    return modelPerformance(this.deps.db, this.clock());
  }

  /** The session's next model calls count towards this phase. */
  setPhase(sessionId: string, phase: Phase): void {
    const live = this.live.get(sessionId);
    if (live) live.phase = phase;
  }

  setState(liveOrId: Live | string, state: SessionState): void {
    const live = typeof liveOrId === "string" ? this.live.get(liveOrId) : liveOrId;
    if (!live || live.info.state === state) return;
    live.info = { ...live.info, state, endedAt: state === "ended" ? this.now() : null };
    this.deps.db.run(
      "UPDATE sessions SET state = ?, ended_at = ? WHERE id = ?",
      state,
      live.info.endedAt,
      live.info.id,
    );
    this.publishSession(live.info);
  }

  end(sessionId: string): void {
    this.deps.supervision?.ended(sessionId);
    const live = this.live.get(sessionId);
    if (!live) return;
    this.setState(live, "ended");
    live.agent.close();
    this.live.delete(sessionId);
    this.deps.apiKeys?.revoke(sessionId);
    this.forget(sessionId);
    this.removeTemp(sessionId);
    this.limiter.pump();
  }

  private forget(sessionId: string): void {
    this.turnsEnded.delete(sessionId);
    this.deps.db.run("DELETE FROM kv WHERE key = ?", supervisedKey(sessionId));
  }

  /**
   * A session's temporary folder goes when it ends. If it cannot go now (a tool still writing), the janitor removes
   * it within the hour: it removes every folder whose session is not running.
   */
  private removeTemp(sessionId: string): void {
    try {
      rmSync(join(this.tempRoot, sessionId), { recursive: true, force: true, maxRetries: 3 });
    } catch (e) {
      this.deps.warn?.(`session ${sessionId}: temporary folder left to the janitor (${String(e)})`);
    }
  }

  /** End a session that may not be running in this process (a head chat after a restart). */
  close(sessionId: string): void {
    if (this.live.has(sessionId)) {
      this.end(sessionId);
      return;
    }
    const info = this.load(sessionId);
    if (!info || info.state === "ended") return;
    this.forget(sessionId);
    this.deps.db.run("UPDATE sessions SET state = 'ended', ended_at = ? WHERE id = ?", this.now(), sessionId);
    this.publishSession({ ...info, state: "ended", endedAt: this.now() });
  }

  runtimeSessionId(sessionId: string): string | null {
    return this.live.get(sessionId)?.runtimeSessionId ?? null;
  }

  tokens(sessionId: string): number {
    return this.live.get(sessionId)?.tokens ?? 0;
  }

  /**
   * Delete transcripts older than the retention (decision 47), files and stored messages; returns the files removed.
   * With the archive on (HEART-162), each session's messages and transcript are appended to it first, and what it
   * could not take is not deleted. Card reports live on the issues. The janitor runs it every hour.
   */
  pruneTranscripts(): string[] {
    const days = this.deps.settings.get().transcripts.retentionDays;
    const cutoff = (this.deps.now ?? (() => new Date()))().getTime() - days * 86_400_000;
    const files = new Map<string, string>();
    if (existsSync(this.deps.transcriptsDir))
      for (const f of readdirSync(this.deps.transcriptsDir)) {
        const p = join(this.deps.transcriptsDir, f);
        if ((statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? cutoff) < cutoff)
          files.set(f.replace(/\.jsonl$/, ""), p);
      }
    const cutoffIso = new Date(cutoff).toISOString();
    if (!this.archive.enabled()) {
      for (const p of files.values()) rmSync(p, { force: true });
      this.deps.db.run(
        "DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE ended_at IS NOT NULL AND ended_at < ?)",
        cutoffIso,
      );
      return [...files.values()];
    }
    const ended = new Map(
      this.deps.db
        .all<Record<string, unknown>>(
          "SELECT * FROM sessions WHERE ended_at IS NOT NULL AND ended_at < ? AND EXISTS (SELECT 1 FROM messages WHERE session_id = sessions.id)",
          cutoffIso,
        )
        .map((row) => [String(row.id), row]),
    );
    const ids = [...new Set([...ended.keys(), ...files.keys()])];
    const removed: string[] = [];
    for (let i = 0; i < ids.length; i += PRUNE_BATCH) {
      const batch = ids.slice(i, i + PRUNE_BATCH);
      const records = batch.map((id) => this.archived(id, ended.get(id) ?? null, files.get(id)));
      // Nothing the archive could not take is deleted; the next sweep tries again.
      if (!this.archive.append(records)) break;
      for (const id of batch) {
        const file = files.get(id);
        if (file) {
          rmSync(file, { force: true });
          removed.push(file);
        }
        if (ended.has(id)) this.deps.db.run("DELETE FROM messages WHERE session_id = ?", id);
      }
    }
    return removed;
  }

  /** One session's archive record: its row, its stored messages when it ended past the retention, its transcript. */
  private archived(id: string, endedRow: Record<string, unknown> | null, file: string | undefined): Filed {
    const session =
      endedRow ??
      this.deps.db.get<Record<string, unknown>>("SELECT * FROM sessions WHERE id = ?", id) ??
      null;
    const messages = endedRow
      ? this.deps.db.all<{ id: string; role: string; text: string; at: string }>(
          "SELECT id, role, text, at FROM messages WHERE session_id = ? ORDER BY at",
          id,
        )
      : [];
    const stored = new Set(messages.map((m) => m.id));
    const transcript = file
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line.trim() !== "" && !stored.has(messageId(line)))
      : [];
    return { type: "session", id, session, messages, transcript };
  }

  /**
   * A release replaces the supervisor: end every session it runs, so none is reported lost when it stops. Cards keep
   * their checkpointed work, and a card's next run resumes its agent's own session (FIX-81).
   */
  endSupervised(): void {
    for (const [id, live] of [...this.live]) if (live.supervised) this.end(id);
  }

  /**
   * The heart is stopping: leave every supervised session running for the next heart, which attaches to it again.
   * Nothing of them is handled or changed here any more.
   */
  detach(): void {
    for (const [id, live] of [...this.live])
      if (live.supervised) {
        live.detached = true;
        this.live.delete(id);
      }
  }

  private async pump(live: Live): Promise<void> {
    for await (const e of live.agent.events) {
      if (live.detached) return;
      this.deps.supervision?.event(live.info.id, e);
      switch (e.type) {
        case "session":
          live.runtimeSessionId = e.runtimeSessionId;
          this.deps.db.run(
            "UPDATE sessions SET runtime_session_id = ? WHERE id = ?",
            e.runtimeSessionId,
            live.info.id,
          );
          break;
        case "text":
          live.resuming = false;
          live.buffer += `${e.text}\n`;
          this.record(live.info.id, "assistant", e.text);
          break;
        case "tool": {
          live.resuming = false;
          this.record(live.info.id, "tool", `${e.name} ${e.summary}`);
          live.turnTools.push(`${e.name} ${e.summary}`);
          const signature = `${e.name} ${e.summary}`;
          live.repeats = signature === live.lastTool ? live.repeats + 1 : 1;
          live.lastTool = signature;
          const limit = this.deps.settings.get().quality.loopDetection;
          if (live.repeats >= limit) {
            const message = `Stopped: the same tool call repeated ${live.repeats} times in a row (${e.name}).`;
            this.record(live.info.id, "system", message);
            live.repeats = 0;
            live.lastTool = "";
            live.swallowResult = true;
            void live.agent.interrupt();
            this.resolve(live, {
              text: message,
              isError: true,
              costUsd: live.info.costUsd,
              tokens: live.tokens,
            });
          }
          break;
        }
        case "llm_call":
          this.account(live, () => {
            live.calls.push(this.ledger.record(this.callContext(live), e.call));
          });
          if (!live.firstCallSeen) {
            live.firstCallSeen = true;
            this.account(live, () => this.promptSizes.firstCall(live.info.id, e.call.inputTokens));
          }
          break;
        case "rate_limit":
          this.deps.usage.onRateLimit(live.info.runtime, e);
          if (e.rejected) live.quota = { window: e.window, resetsAt: e.resetsAt };
          break;
        case "error":
          if (this.keyRejected(live)) live.unavailable = "auth";
          if (!live.unavailable && e.unavailable) live.unavailableText = e.message;
          live.unavailable ??= e.unavailable ?? availabilityCause(e.message);
          this.record(live.info.id, "system", `error: ${e.message}`);
          this.settle(live, "error");
          if (live.resuming) {
            this.refuseResume(live);
            break;
          }
          this.resolve(live, {
            text: live.buffer,
            isError: true,
            costUsd: live.info.costUsd,
            tokens: live.tokens,
          });
          break;
        case "result": {
          // A key the provider refused (or a missing one) makes the turn an availability failure, whatever the agent
          // made of the refusal.
          const keyRefused = this.keyRejected(live);
          if (keyRefused) live.unavailable = "auth";
          const isError = e.isError || keyRefused;
          // A resumed turn that failed before doing anything, and not for quota: the runtime refused the resume.
          if (live.resuming && isError && !live.quota && !live.buffer.trim()) {
            this.settle(live, "error");
            this.refuseResume(live);
            break;
          }
          if (!isError) live.resuming = false;
          if (isError && !live.quota) {
            if (!live.unavailable && e.unavailable) live.unavailableText = e.text;
            live.unavailable ??= e.unavailable ?? availabilityCause(e.text);
          }
          const costUsd = live.priorCostUsd + e.costUsd;
          const delta = Math.max(0, costUsd - live.info.costUsd);
          live.info = { ...live.info, costUsd };
          // Budget tokens are new work only: cache reads repeat context already counted and would exhaust
          // a card's budget within a few turns. They are still recorded in the runs table.
          live.tokens = e.usage.input + e.usage.output + e.usage.cacheWrite;
          this.deps.db.run("UPDATE sessions SET cost_usd = ? WHERE id = ?", costUsd, live.info.id);
          this.deps.db.run(
            `INSERT INTO runs (id, session_id, project, card_id, runtime, model, cost_usd, input_tokens, output_tokens,
               cache_read_tokens, cache_write_tokens, duration_ms, brain_version, started_at, ended_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            randomUUID(),
            live.info.id,
            live.info.project,
            live.info.cardId,
            live.info.runtime,
            live.requestModel,
            delta,
            e.usage.input,
            e.usage.output,
            e.usage.cacheRead,
            e.usage.cacheWrite,
            e.durationMs,
            this.deps.brainVersion,
            this.now(),
            this.now(),
          );
          const outcome = live.swallowResult ? "loop" : !isError ? "ok" : live.quota ? "quota" : "error";
          this.settle(live, outcome, e.models);
          this.publishSession(live.info);
          const text = e.text || live.buffer;
          live.buffer = "";
          if (live.swallowResult) {
            live.swallowResult = false;
            break;
          }
          this.resolve(live, { text, isError, costUsd, tokens: live.tokens });
          break;
        }
      }
    }
    if (live.detached) return;
    // Calls of a turn that never ended: the session was closed or its runtime stopped.
    if (live.calls.length > 0) this.settle(live, "error");
    // A resumed session whose runtime stopped before accepting it never resumed.
    if (live.resuming) this.refuseResume(live);
    // The runtime closed the stream. A chat started again under the same id must not be ended by its old stream.
    this.resolve(live, { text: live.buffer, isError: true, costUsd: live.info.costUsd, tokens: live.tokens });
    if (this.live.get(live.info.id) === live) {
      this.setState(live, "ended");
      this.live.delete(live.info.id);
      this.deps.apiKeys?.revoke(live.info.id);
      this.forget(live.info.id);
      this.removeTemp(live.info.id);
      this.forgetAttemptLater(live.info.id);
      this.limiter.pump();
    }
  }

  /**
   * A runtime whose stream ended on its own: the supervision may resume its session in place right away (its agent's
   * process exited), so its attempt is forgotten only if nothing started the session again meanwhile.
   */
  private forgetAttemptLater(sessionId: string): void {
    const supervision = this.deps.supervision;
    if (!supervision) return;
    const timer = setTimeout(() => {
      if (!this.live.has(sessionId)) supervision.ended(sessionId);
    }, 60_000);
    timer.unref?.();
  }

  private callContext(live: Live): CallContext {
    const { id, runtime, project, kind, cardId } = live.info;
    const chatCard = kind === "head" ? (this.chats.get(id)?.info.cardId ?? null) : null;
    return {
      sessionId: id,
      runtime,
      requestModel: live.requestModel,
      requestEffort: live.requestEffort,
      project,
      cardId: cardId ?? chatCard,
      phase: live.phase ?? (chatCard ? "interview" : PHASE_OF[kind]),
      // A row of a session stored without a role (older heart) still gets one, from its kind.
      role: live.info.role || ROLE_OF[kind],
    };
  }

  private settle(live: Live, outcome: CallOutcome, models?: ModelTurnUsage[]): void {
    const calls = live.calls.splice(0);
    this.account(live, () => this.ledger.settle(this.callContext(live), calls, outcome, models));
  }

  /** The ledger only measures: a failure to write it is reported and never stops the session. */
  private account(live: Live, write: () => void): void {
    try {
      write();
    } catch (e) {
      const error = new Error(`usage of session ${live.info.id} was not recorded: ${String(e)}`, {
        cause: e,
      });
      if (this.deps.problem) this.deps.problem(error);
      else this.deps.warn?.(error.message);
    }
  }

  /** The runtime refused to resume the session: the turn waiting for it, or else its next send, is told so. */
  private refuseResume(live: Live): void {
    live.resuming = false;
    this.record(live.info.id, "system", "The runtime could not resume this session.");
    if (live.waiters.length > 0)
      this.resolve(live, {
        text: "",
        isError: true,
        costUsd: live.info.costUsd,
        tokens: 0,
        resumeRefused: true,
      });
    else if (this.live.get(live.info.id) === live) this.refused.add(live.info.id);
  }

  /**
   * A turn failed for availability: its attempt counts neither for nor against the model. A context overflow is not
   * one of these: the model could not do the work.
   */
  private markUnavailable(live: Live): void {
    const cause = this.unavailable(live)?.cause;
    if (!cause || cause === "context_overflow") return;
    this.account(live, () => this.ledger.markUnavailable(this.callContext(live), cause));
  }

  private resolve(live: Live, r: TurnResult): void {
    if (r.isError) this.markUnavailable(live);
    const w = live.waiters.shift();
    const source = w && this.turnStarters.get(w);
    if (source) this.turnsEnded.set(live.info.id, source);
    else this.turnsEnded.delete(live.info.id);
    if (w)
      w({
        ...r,
        quota: r.isError ? live.quota : null,
        unavailable: r.isError ? this.unavailable(live) : null,
      });
    if (live.waiters.length === 0) {
      live.idle = true;
      if (live.info.state === "running") this.setState(live, "waiting_user");
      // A chat between turns no longer counts toward the concurrency: a waiting start may go.
      if (isChat(live.info.kind)) this.limiter.pump();
    }
  }

  private unavailable(live: Live): Unavailable | null {
    if (live.quota) return { cause: "rate_limit", resetsAt: live.quota.resetsAt };
    if (!live.unavailable) return null;
    return {
      cause: live.unavailable,
      resetsAt: null,
      // Only an unreachable runtime is told with its own words (the notification quotes them).
      ...(live.unavailable === "unreachable" && live.unavailableText ? { detail: live.unavailableText } : {}),
    };
  }

  private record(sessionId: string, role: ChatMessage["role"], text: string): void {
    const settings = this.deps.settings.get();
    const safe = settings.transcripts.maskSecrets ? maskSecrets(text) : text;
    const message: ChatMessage = { id: randomUUID(), sessionId, role, text: safe, at: this.now() };
    this.deps.db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
      message.id,
      sessionId,
      role,
      safe,
      message.at,
    );
    mkdirSync(this.deps.transcriptsDir, { recursive: true });
    appendFileSync(join(this.deps.transcriptsDir, `${sessionId}.jsonl`), `${JSON.stringify(message)}\n`);
    const info = this.live.get(sessionId)?.info;
    this.deps.hub.publish(
      { type: "chat.message", message: withQuestions(message, info?.kind) },
      info?.project ?? null,
    );
  }

  private publishSession(info: SessionInfo): void {
    this.deps.hub.publish({ type: "session.updated", session: this.withMode(info) }, info.project);
  }

  private load(id: string): SessionInfo | undefined {
    const row = this.deps.db.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", id);
    return row ? toInfo(row) : undefined;
  }
}

interface SessionRow {
  id: string;
  project: string | null;
  kind: SessionKind;
  state: SessionState;
  title: string;
  card_id: string | null;
  runtime: RuntimeId;
  tier: Tier;
  role: Role;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
}

function toInfo(r: SessionRow): SessionInfo {
  return {
    id: r.id,
    project: r.project,
    kind: r.kind,
    state: r.state,
    title: r.title,
    cardId: r.card_id,
    runtime: r.runtime,
    tier: r.tier,
    role: r.role,
    costUsd: r.cost_usd,
    startedAt: r.started_at,
    endedAt: r.ended_at,
  };
}

/** Chats wait for the user between turns: only their turns count toward the start limiter's concurrency. */
function isChat(kind: SessionKind): boolean {
  return kind === "head" || kind === "global";
}

/** Sessions' temporary folders, one per session, inside the state folder. */
export function tempIn(home: string): string {
  return join(home, "tmp");
}

/**
 * Status files are for heads only (ADR 0012): executors and reviewers never read them, and a project's head reads
 * its own project's folder only. The global head reads them all.
 */

function hiddenStatus(statusDir: string, spec: StartSession): string[] {
  if (spec.level !== "planner") return [statusDir];
  if (spec.project === null) return [];
  const others = existsSync(statusDir) ? readdirSync(statusDir).filter((p) => p !== spec.project) : [];
  return others.map((p) => join(statusDir, p));
}
