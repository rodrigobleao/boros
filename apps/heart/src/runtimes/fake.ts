import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type AgentEvent,
  type AgentSession,
  type AvailabilityCause,
  Channel,
  type LlmCall,
  type ModelTurnUsage,
  type QuotaReading,
  type RuntimeAdapter,
  type StartOptions,
} from "./types";

export interface FakeScript {
  /** Reply text for each user message, by order. Falls back to an echo. */
  replies?: string[];
  /**
   * Full control: compute the reply from the session options, the message and the turn number; `inspected` holds the
   * answers of the inspector tools this turn called (see `inspect`), in order.
   */
  respond?: (opts: StartOptions, text: string, turn: number, inspected?: string[]) => string;
  /**
   * Inspector tools the agent calls on a turn before answering, by name with their input (ADR 0049). A name the
   * session was not given answers as an unknown tool, as a runtime would refuse it.
   */
  inspect?: (
    opts: StartOptions,
    text: string,
    turn: number,
  ) => Array<{ tool: string; input: unknown }> | undefined;
  /** Files an executor "writes" in its worktree on the first message; a function gives each session its own. */
  writes?: Record<string, string> | ((opts: StartOptions) => Record<string, string>);
  /** Tool calls the agent "makes" on each turn before answering. */
  tools?: (turn: number) => Array<{ name: string; summary: string }>;
  /**
   * A turn the runtime refuses because its quota is exhausted (when this returns a reset time or null), on the session
   * window unless it names another. `replay`: the runtime delivers the refusal twice, as a replayed stream does.
   * `afterTools`: the refusal comes after the turn's inspector tool calls (`inspect`), as a compaction refused for
   * quota in the middle of a turn does.
   */
  quota?: (
    opts: StartOptions,
    text: string,
    turn: number,
  ) =>
    | { resetsAt: string | null; window?: "session" | "weekly"; replay?: boolean; afterTools?: boolean }
    | undefined;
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
  /** What the read-only quota reader returns (a function may throw to fail); absent = the fake has no reader. */
  quotaReading?: QuotaReading | (() => QuotaReading);
  /** The clock the session window's readings are timed on (default: the real one), for tests on an injected clock. */
  clock?: () => number;
  costPerTurn?: number;
  /** How much of the session window each answered turn uses, as a fraction (default 0.01). */
  utilizationPerTurn?: number;
  /**
   * A turn that fails because the network is down: the runtime answers with a connection error and does nothing, and
   * its session stays open (as a real runtime's does).
   */
  network?: (opts: StartOptions, text: string, turn: number) => boolean;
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

  catalogue() {
    return { supportsEffort: true, models: [{ id: "fake", label: "Fake model" }] };
  }
  /** The session window's use, a fraction 0..1. */
  utilization = 0.1;
  sessions: StartOptions[] = [];
  /** Every message sent to a session, by the session's index in `sessions`. */
  messages: Array<{ session: number; text: string }> = [];
  /** Every inspector tool call a session made, with its answer, by the session's index in `sessions`. */
  inspections: Array<{ session: number; tool: string; input: unknown; output: string }> = [];
  /** How many times each session (by its index in `sessions`) was interrupted. */
  interrupts: number[] = [];
  /** The runtime's sessions by id, which outlive the heart's process like a real runtime's stored sessions. */
  private runtimeSessions = new Map<string, FakeRuntimeSession>();

  /** How many times the read-only quota reader ran. */
  quotaReads = 0;

  constructor(private readonly script: FakeScript = {}) {
    if (script.quotaReading !== undefined) {
      const reading = script.quotaReading;
      this.readQuota = async () => {
        this.quotaReads++;
        return typeof reading === "function" ? reading() : reading;
      };
    }
  }

  readQuota?: () => Promise<QuotaReading>;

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
            utilization: 1,
            resetsAt: new Date((this.script.clock?.() ?? Date.now()) + waitMs).toISOString(),
            rejected: false,
            source: "fake",
          });
        }
        const answer = (fn: () => void) =>
          waitMs === undefined ? queueMicrotask(fn) : void setTimeout(fn, waitMs);
        answer(() => {
          const turn = state.turn;
          if (this.script.network?.(opts, text, turn)) {
            events.push({
              type: "result",
              isError: true,
              text: "API Error: Connection error. (getaddrinfo ENOTFOUND api.example.com)",
              costUsd: state.cost,
              durationMs: 5,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            });
            return;
          }
          const refused = this.script.quota?.(opts, text, turn);
          const refuse = (r: NonNullable<typeof refused>) => {
            state.turn++;
            const window = r.window ?? "session";
            for (let i = r.replay ? 2 : 1; i > 0; i--) {
              events.push({
                type: "rate_limit",
                window,
                windowMinutes: window === "session" ? 300 : 7 * 24 * 60,
                utilization: 1,
                resetsAt: r.resetsAt,
                rejected: true,
                source: "fake",
              });
              events.push({
                type: "result",
                isError: true,
                text: "Quota exhausted.",
                costUsd: state.cost,
                durationMs: 5,
                usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              });
            }
          };
          if (refused && !refused.afterTools) {
            refuse(refused);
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
          const calls = this.script.inspect?.(opts, text, turn) ?? [];
          const end = (outputs: string[]) =>
            refused ? refuse(refused) : this.answerTurn(opts, text, turn, outputs, state, events);
          if (calls.length === 0) {
            end([]);
            return;
          }
          void (async () => {
            const outputs: string[] = [];
            for (const call of calls) {
              const found = opts.inspector?.find((t) => t.name === call.tool);
              events.push({ type: "tool", name: call.tool, summary: JSON.stringify(call.input ?? {}) });
              const output = found ? await found.handler(call.input) : `Unknown tool ${call.tool}.`;
              this.inspections.push({ session: index, tool: call.tool, input: call.input, output });
              outputs.push(output);
            }
            end(outputs);
          })();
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

  /** The end of an answered turn: the reply, its tool calls and model calls, its usage. */
  private answerTurn(
    opts: StartOptions,
    text: string,
    turn: number,
    inspected: string[],
    state: FakeRuntimeSession,
    events: Channel<AgentEvent>,
  ): void {
    const reply =
      this.script.respond?.(opts, text, turn, inspected) ??
      this.script.replies?.[turn] ??
      `ack: ${text.slice(0, 80)}`;
    for (const call of this.script.calls?.(turn) ?? []) events.push({ type: "llm_call", call });
    for (const t of this.script.tools?.(turn) ?? []) events.push({ type: "tool", ...t });
    const models = this.script.models?.(turn);
    state.turn++;
    state.cost += this.script.costPerTurn ?? 0.01;
    this.utilization = Math.min(1, this.utilization + (this.script.utilizationPerTurn ?? 0.01));
    events.push({ type: "text", text: reply });
    events.push({
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: this.utilization,
      resetsAt: new Date((this.script.clock?.() ?? Date.now()) + 3_600_000).toISOString(),
      rejected: false,
      source: "fake",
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
  }
}
