import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type AgentEvent,
  type AgentSession,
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
  /** Model calls the agent reports on each turn, and the provider's totals per model for it. */
  calls?: (turn: number) => LlmCall[];
  models?: (turn: number) => ModelTurnUsage[];
  costPerTurn?: number;
  utilizationPerTurn?: number;
}

/**
 * Deterministic, free test double (decision: stack — "fake agent adapter"). It behaves like a runtime:
 * streams text, writes files when acting as an executor, reports cost and rate limits.
 */
export class FakeAdapter implements RuntimeAdapter {
  readonly id = "fake" as const;
  utilization = 10;
  sessions: StartOptions[] = [];

  constructor(private readonly script: FakeScript = {}) {}

  async status() {
    return { installed: true, version: "fake-1.0.0", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    this.sessions.push(opts);
    const events = new Channel<AgentEvent>();
    let turn = 0;
    let wrote = false;
    let cost = 0;
    events.push({ type: "session", runtimeSessionId: `fake-${this.sessions.length}` });
    return {
      events,
      send: (text) => {
        queueMicrotask(() => {
          const refused = this.script.quota?.(opts, text, turn);
          if (refused) {
            turn++;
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
              costUsd: cost,
              durationMs: 5,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            });
            return;
          }
          // The first answered turn does the work, as a refused turn changes nothing.
          if (!wrote && opts.level === "executor") {
            wrote = true;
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
          const reply =
            this.script.respond?.(opts, text, turn) ??
            this.script.replies?.[turn] ??
            `ack: ${text.slice(0, 80)}`;
          for (const call of this.script.calls?.(turn) ?? []) events.push({ type: "llm_call", call });
          for (const t of this.script.tools?.(turn) ?? []) events.push({ type: "tool", ...t });
          const models = this.script.models?.(turn);
          turn++;
          cost += this.script.costPerTurn ?? 0.01;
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
            costUsd: cost,
            durationMs: 5,
            usage: { input: 100 * turn, output: 50 * turn, cacheRead: 0, cacheWrite: 0 },
            ...(models ? { models } : {}),
          });
        });
      },
      interrupt: async () => {},
      close: () => events.close(),
    };
  }
}
