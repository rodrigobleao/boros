import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type AgentEvent,
  type AgentSession,
  type AvailabilityCause,
  Channel,
  type LlmCall,
  type ModelTurnUsage,
  type RuntimeAdapter,
  type StartOptions,
} from "./types";

export interface FakeScript {
  /** Reply text for each user message, by order. Falls back to an echo. */
  replies?: string[];
  /** Full control: compute the reply from the session options, the message and the turn number. */
  respond?: (opts: StartOptions, text: string, turn: number) => string;
  /** Files an executor "writes" in its worktree on the first message; a function gives each session its own. */
  writes?: Record<string, string> | ((opts: StartOptions) => Record<string, string>);
  /** Tool calls the agent "makes" on each turn before answering. */
  tools?: (turn: number) => Array<{ name: string; summary: string }>;
  /** A turn the runtime refuses because its quota is exhausted (when this returns a reset time or null). */
  quota?: (opts: StartOptions, text: string, turn: number) => { resetsAt: string | null } | undefined;
  /**
   * A turn the runtime cannot serve for another availability reason (a failed login, an unreachable service, a context
   * that overflowed): it ends as an error that says so.
   */
  unavailable?: (
    opts: StartOptions,
    text: string,
    turn: number,
  ) => Exclude<AvailabilityCause, "rate_limit"> | undefined;
  /**
   * A turn that ends as an error result with this text and no availability flag, as a runtime reports a failed turn
   * (its adapter may still read an availability cause from the text).
   */
  fail?: (opts: StartOptions, text: string, turn: number) => string | undefined;
  /** Model calls the agent reports on each turn, and the provider's totals per model for it. */
  calls?: (turn: number) => LlmCall[];
  models?: (turn: number) => ModelTurnUsage[];
  /**
   * A turn that hangs after its writes: the agent emits nothing more until it is interrupted, then ends the turn as
   * an error (a run the heart is killed in the middle of never sees that). With `ignoreInterrupt` it never ends by
   * itself (a runtime that stopped answering).
   */
  hang?: (opts: StartOptions, text: string, turn: number) => boolean | "ignoreInterrupt";
  /**
   * A turn during which the runtime waits on a used-up quota window for this many ms (it reports the window at 100%
   * and emits nothing meanwhile), then answers as usual.
   */
  quotaWait?: (opts: StartOptions, text: string, turn: number) => number | undefined;
  costPerTurn?: number;
  utilizationPerTurn?: number;
  /** A resume the runtime refuses (its session is gone): the session fails before any turn, as a real runtime does. */
  refuseResume?: (opts: StartOptions) => boolean;
}

/** What a fake runtime session has done so far: a resumed session continues from it. */
interface FakeRuntimeSession {
  turn: number;
  /** Cumulative, as real runtimes report it. */
  cost: number;
  /** Whether an executor already wrote its files. */
  wrote: boolean;
}

/**
 * Deterministic, free test double (decision: stack — "fake agent adapter"). It behaves like a runtime:
 * streams text, writes files when acting as an executor, reports cost and rate limits.
 */
export class FakeAdapter implements RuntimeAdapter {
  readonly id = "fake" as const;
  utilization = 10;
  sessions: StartOptions[] = [];
  /** Every message sent to a session, by the session's index in `sessions`. */
  messages: Array<{ session: number; text: string }> = [];
  /** How many times each session (by its index in `sessions`) was interrupted. */
  interrupts: number[] = [];
  /** The runtime's sessions by id, which outlive the heart's process like a real runtime's stored sessions. */
  private runtimeSessions = new Map<string, FakeRuntimeSession>();

  constructor(private readonly script: FakeScript = {}) {}

  async status() {
    return { installed: true, version: "fake-1.0.0", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    this.sessions.push(opts);
    const index = this.sessions.length - 1;
    const events = new Channel<AgentEvent>();
    this.interrupts[index] = 0;
    if (opts.resume !== undefined && this.script.refuseResume?.(opts)) {
      events.push({ type: "error", message: `No conversation found with session ID: ${opts.resume}` });
      events.close();
      return { events, send: () => {}, interrupt: async () => {}, close: () => events.close() };
    }
    const id = opts.resume ?? `fake-${this.sessions.length}`;
    // A resumed session goes on counting its turns and cost, as a real runtime's totals do.
    const state = this.runtimeSessions.get(id) ?? { turn: 0, cost: 0, wrote: false };
    this.runtimeSessions.set(id, state);
    /** Ends the hung turn, when one hangs and answers an interrupt. */
    let hung: (() => void) | null = null;
    events.push({ type: "session", runtimeSessionId: id });
    return {
      events,
      send: (text) => {
        this.messages.push({ session: index, text });
        const waitMs = this.script.quotaWait?.(opts, text, state.turn);
        if (waitMs !== undefined) {
          events.push({
            type: "rate_limit",
            window: "session",
            windowMinutes: 300,
            utilizationPct: 100,
            resetsAt: new Date(Date.now() + waitMs).toISOString(),
            rejected: false,
          });
        }
        const answer = (fn: () => void) =>
          waitMs === undefined ? queueMicrotask(fn) : void setTimeout(fn, waitMs);
        answer(() => {
          const turn = state.turn;
          const refused = this.script.quota?.(opts, text, turn);
          if (refused) {
            state.turn++;
            events.push({
              type: "rate_limit",
              window: "session",
              windowMinutes: 300,
              utilizationPct: 100,
              resetsAt: refused.resetsAt,
              rejected: true,
            });
            events.push({
              type: "result",
              isError: true,
              text: "Quota exhausted.",
              costUsd: state.cost,
              durationMs: 5,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            });
            return;
          }
          const unavailable = this.script.unavailable?.(opts, text, turn);
          if (unavailable) {
            state.turn++;
            events.push({
              type: "result",
              isError: true,
              text: `Unavailable: ${unavailable}.`,
              costUsd: state.cost,
              durationMs: 5,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              unavailable,
            });
            return;
          }
          const failure = this.script.fail?.(opts, text, turn);
          if (failure !== undefined) {
            state.turn++;
            events.push({
              type: "result",
              isError: true,
              text: failure,
              costUsd: state.cost,
              durationMs: 5,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            });
            return;
          }
          // The first answered turn does the work, as a refused turn changes nothing.
          if (!state.wrote && opts.level === "executor") {
            state.wrote = true;
            const writes =
              typeof this.script.writes === "function"
                ? this.script.writes(opts)
                : (this.script.writes ?? {});
            for (const [file, content] of Object.entries(writes)) {
              const path = join(opts.cwd, file);
              mkdirSync(dirname(path), { recursive: true });
              writeFileSync(path, content);
            }
          }
          // A hung turn: what it wrote stays, nothing else happens until it is interrupted (if ever).
          const hangs = this.script.hang?.(opts, text, turn);
          if (hangs) {
            state.turn++;
            if (hangs === true)
              hung = () =>
                events.push({
                  type: "result",
                  isError: true,
                  text: "Interrupted.",
                  costUsd: state.cost,
                  durationMs: 5,
                  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                });
            return;
          }
          const reply =
            this.script.respond?.(opts, text, turn) ??
            this.script.replies?.[turn] ??
            `ack: ${text.slice(0, 80)}`;
          for (const call of this.script.calls?.(turn) ?? []) events.push({ type: "llm_call", call });
          for (const t of this.script.tools?.(turn) ?? []) events.push({ type: "tool", ...t });
          const models = this.script.models?.(turn);
          state.turn++;
          state.cost += this.script.costPerTurn ?? 0.01;
          this.utilization = Math.min(100, this.utilization + (this.script.utilizationPerTurn ?? 1));
          events.push({ type: "text", text: reply });
          events.push({
            type: "rate_limit",
            window: "session",
            windowMinutes: 300,
            utilizationPct: this.utilization,
            resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
            rejected: false,
          });
          events.push({
            type: "result",
            isError: false,
            text: reply,
            costUsd: state.cost,
            durationMs: 5,
            usage: { input: 100 * state.turn, output: 50 * state.turn, cacheRead: 0, cacheWrite: 0 },
            ...(models ? { models } : {}),
          });
        });
      },
      interrupt: async () => {
        this.interrupts[index] = (this.interrupts[index] ?? 0) + 1;
        const end = hung;
        hung = null;
        end?.();
      },
      close: () => events.close(),
    };
  }
}
