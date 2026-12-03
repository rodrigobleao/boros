import type { RuntimeId } from "@boros/shared";
import type { SandboxPolicy } from "../sandbox/policy";

export type PermissionLevel = "planner" | "investigator" | "executor";

export interface StartOptions {
  /** Working directory: the card's worktree for fangs and reviewers, the project's main repository for heads.
   * The runtime loads the repository's own CLAUDE.md / AGENTS.md / .claude/ from here, like any coding agent. */
  cwd: string;
  model: string;
  level: PermissionLevel;
  /** BOROS's own rules + the card or project facts (Constitution, protocol, card brief). */
  instructions: string;
  /** Extra read-only directories: other repos of the project, reference implementations, the catalog. */
  readDirs: string[];
  /** BOROS's own control skills (brain/skills), mounted for heads. Project skills load from the repository. */
  skillDirs: string[];
  sandbox: SandboxPolicy;
  /** Resume a previous runtime session (same model) instead of starting fresh. */
  resume?: string;
  allowWebSearch: boolean;
}

export type AgentEvent =
  | { type: "session"; runtimeSessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  | {
      type: "result";
      isError: boolean;
      text: string;
      costUsd: number;
      durationMs: number;
      usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
    }
  | {
      type: "rate_limit";
      /** "session" = the runtime's short rolling window; "weekly" = its long one. */
      window: "session" | "weekly";
      windowMinutes: number | null;
      utilizationPct: number | null;
      resetsAt: string | null;
      rejected: boolean;
    }
  | { type: "error"; message: string };

export interface AgentSession {
  /** Send a user message (first prompt or a mid-work message). */
  send(text: string): void;
  interrupt(): Promise<void>;
  close(): void;
  events: AsyncIterable<AgentEvent>;
}

export interface RuntimeStatus {
  installed: boolean;
  version: string | null;
  detail: string;
}

export interface RuntimeAdapter {
  id: RuntimeId;
  status(): Promise<RuntimeStatus>;
  start(opts: StartOptions): AgentSession;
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
