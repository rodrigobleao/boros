import type { Effort, RuntimeId } from "@boros/shared";
import type { InspectorTool } from "../inspector/types";
import type { SandboxPolicy } from "../sandbox/policy";

export type PermissionLevel = "planner" | "investigator" | "executor";

export interface StartOptions {
  /** Working directory: the card's worktree for fangs and reviewers, the project's main repository for heads.
   * The runtime loads the repository's own CLAUDE.md / AGENTS.md / .claude/ from here, like any coding agent. */
  cwd: string;
  model: string;
  /** How hard the model thinks; absent = the runtime's default. Only set for runtimes with effort support. */
  effort?: Effort;
  level: PermissionLevel;
  /** boros's own rules + the card or project facts (Constitution, protocol, card brief). */
  instructions: string;
  /** Extra read-only directories: other repos of the project, reference implementations, the prey. */
  readDirs: string[];
  /** boros's own control skills (brain/skills), mounted for heads. Project skills load from the repository. */
  skillDirs: string[];
  sandbox: SandboxPolicy;
  /** Resume a previous runtime session (same model) instead of starting fresh. */
  resume?: string;
  allowWebSearch: boolean;
  /** A session that must use no tool at all (it reads only what its prompt quotes): the runtime enforces it. */
  noTools?: boolean;
  /**
   * boros's read-only inspector tools (ADR 0049), given to heads, the judge and rescue. A runtime that cannot expose
   * in-process tools yet ignores them.
   */
  inspector?: InspectorTool[];
}

/** Token counts as the OpenTelemetry GenAI conventions define them, for any vendor. */
export interface TokenUsage {
  /** All input, cache reads and writes included. */
  inputTokens: number;
  /** All output, reasoning included. */
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  /** The part of the cache writes kept for an hour, which costs more. */
  cacheCreation1hInputTokens: number;
  /** Null when the runtime does not report it. */
  reasoningOutputTokens: number | null;
  webSearchRequests: number;
}

export interface LlmCall extends TokenUsage {
  provider: string;
  /** The model that answered; null when the runtime does not say. */
  responseModel: string | null;
  latencyMs: number | null;
}

/** What the provider counted for one model during one turn, calls not reported one by one included. */
export interface ModelTurnUsage {
  provider: string;
  model: string;
  /** The provider's own cost; null when it reports none. */
  costUsd: number | null;
  usage: TokenUsage;
}

/**
 * Why a runtime could not do the work, as opposed to the work failing on its merits (ADR 0031): a used-up quota, a
 * failed login, a runtime that is unreachable or not installed, or a context that overflowed. Such a failure moves
 * the work to the next eligible AI of the list.
 */
export const AVAILABILITY_CAUSES = ["rate_limit", "auth", "unreachable", "context_overflow"] as const;
export type AvailabilityCause = (typeof AVAILABILITY_CAUSES)[number];

export type AgentEvent =
  | { type: "session"; runtimeSessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  /** The agent's own process, for a runtime that knows it (HEART-122): its tools run under it. */
  | { type: "process"; pid: number }
  /** The running tool's output so far, in bytes, for a runtime that streams it (HEART-122). */
  | { type: "tool_output"; bytes: number }
  | { type: "llm_call"; call: LlmCall }
  | {
      type: "result";
      isError: boolean;
      text: string;
      costUsd: number;
      durationMs: number;
      usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
      /** This turn's totals per model, from runtimes whose provider reports them. */
      models?: ModelTurnUsage[];
      /** Set by an adapter that knows the turn failed for availability, not on its merits. */
      unavailable?: AvailabilityCause;
    }
  | {
      type: "rate_limit";
      /** "session" = the runtime's short rolling window; "weekly" = its long one. */
      window: "session" | "weekly";
      windowMinutes: number | null;
      /** How much of the window is used, as a fraction 0..1 whatever scale the vendor reports in. */
      utilization: number | null;
      resetsAt: string | null;
      rejected: boolean;
      /** Where the reading came from, e.g. `rate_limit_event`, `refusal`, `rate_limits` (kept with the reading). */
      source: string;
    }
  | { type: "error"; message: string; unavailable?: AvailabilityCause };

export interface AgentSession {
  /** Send a user message (first prompt or a mid-work message). */
  send(text: string): void;
  interrupt(): Promise<void>;
  close(): void;
  events: AsyncIterable<AgentEvent>;
}

/** How a runtime's CLI is logged in; read from the CLI's own status command, never from a credential file. */
export const LOGIN_STATES = ["chatgpt", "api_key", "signed_out", "unknown"] as const;
export type LoginState = (typeof LOGIN_STATES)[number];

/** The models a runtime itself listed. */
export interface ModelListing {
  ids: string[];
  source: "reported";
}

export interface RuntimeStatus {
  installed: boolean;
  version: string | null;
  detail: string;
  /** How the runtime is logged in; absent for a runtime that does not report it. */
  login?: LoginState;
  /** One line about the login. */
  loginDetail?: string;
  /** The models the runtime lists; null when it cannot (see `modelsReason`); absent for a runtime that does not. */
  models?: ModelListing | null;
  /** Why `models` is null. */
  modelsReason?: string | null;
}

/** One quota window as a runtime reports it, in the vendor-neutral shape; null = the runtime did not say. */
export interface QuotaWindowReading {
  usedPct: number | null;
  windowMinutes: number | null;
  resetsAt: string | null;
}

/** What a read-only quota reader returns: either window may be absent when the runtime has no such window. */
export interface QuotaReading {
  session: QuotaWindowReading | null;
  weekly: QuotaWindowReading | null;
}

/** A model a runtime offers, for choosing one by hand (UI-41). */
export interface RuntimeModel {
  id: string;
  label: string;
}

/** What an adapter offers for choosing a model: its models and whether it takes an effort level. */
export interface ModelCatalogue {
  models: RuntimeModel[];
  supportsEffort: boolean;
}

export interface RuntimeAdapter {
  id: RuntimeId;
  /** The models this runtime offers and whether it supports effort levels; absent = the runtime lists none. */
  catalogue?(): ModelCatalogue;
  status(): Promise<RuntimeStatus>;
  start(opts: StartOptions): AgentSession;
  /**
   * Optional read-only quota reader (ADR 0055): reads the plan's windows without starting a model turn. It throws
   * when it cannot read (binary missing, timeout, unknown shape); a runtime with no such source leaves it out. `signal`
   * aborts when the heart gives up on the read: the reader then stops whatever it started (a process, a connection).
   */
  readQuota?(signal?: AbortSignal): Promise<QuotaReading>;
}

/** A tiny async queue used to feed streaming input and to expose events as an async iterable. */
export class Channel<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: Array<(r: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

/**
 * Runs agent sessions outside the heart (the session supervisor, ADR 0058): they outlive a heart restart, and the next
 * heart attaches to them by the heart's own session id.
 */
export interface SessionSupervisor {
  start(sessionId: string, runtime: RuntimeId, opts: StartOptions): AgentSession;
  /**
   * The session again, from the first output the heart has not handled. `inspector` answers its tool calls, those
   * the previous heart left unanswered included.
   */
  attach(sessionId: string, inspector?: InspectorTool[]): AgentSession;
  /** The sessions the supervisor holds. */
  hosted(): Promise<Array<{ sessionId: string; ended: boolean }>>;
  /** End a session the heart no longer wants. */
  discard(sessionId: string): Promise<void>;
  /** The supervisor went away: the sessions attached to it are lost. */
  onLost(listener: (sessionIds: string[]) => void): void;
  /** The protocol version agreed with the running supervisor at attach (ADR 0058). */
  protocol(): Promise<number>;
  /** Stop the supervisor and every session it runs: a release replaces it. The next session starts a new one. */
  shutdown(): Promise<void>;
}
