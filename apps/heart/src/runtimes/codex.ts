import { execa } from "execa";
import { type AgentEvent, type AgentSession, Channel, type RuntimeAdapter, type StartOptions } from "./types";

/** Arguments of one `codex exec` turn, with the boros policy translated into Codex's own options. */
export function codexArgs(opts: StartOptions, session: string | null, prompt: string): string[] {
  const sandbox = opts.level === "executor" ? "workspace-write" : "read-only";
  const args = ["exec", "--json", "--sandbox", sandbox, "--skip-git-repo-check", "-C", opts.cwd];
  // workspace-write already covers the working folder; every other writable path must be listed. JSON strings
  // and string arrays are valid TOML values.
  const extraRoots = opts.sandbox.writable.filter((p) => p !== opts.cwd);
  if (opts.level === "executor" && extraRoots.length > 0)
    args.push("-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(extraRoots)}`);
  // Set explicitly too: the user's Codex config may restrict what the shell inherits from the process.
  for (const [name, value] of Object.entries(opts.sandbox.env))
    args.push("-c", `shell_environment_policy.set.${name}=${JSON.stringify(value)}`);
  if (opts.model && opts.model !== "default") args.push("-m", opts.model);
  return session ? [...args, "resume", session, prompt] : [...args, prompt];
}

/**
 * Codex CLI adapter (spike S4). Each user message runs one non-interactive `codex exec` turn with JSON
 * events, resuming the same Codex session afterwards. Codex enforces the boros policy through its own
 * OS sandbox in `workspace-write` (executor) or `read-only` (planner/investigator) mode; `boros doctor`
 * must prove isolation before Codex may execute cards. Codex does not expose plan usage: its usage is
 * reported as unknown, never invented.
 */
export class CodexAdapter implements RuntimeAdapter {
  readonly id = "codex" as const;

  async status() {
    try {
      const { stdout } = await execa("codex", ["--version"], { timeout: 15_000 });
      return { installed: true, version: stdout.trim(), detail: "Codex CLI found" };
    } catch {
      return {
        installed: false,
        version: null,
        detail: "Codex CLI not found: `brew install codex`, then `codex login`",
      };
    }
  }

  start(opts: StartOptions): AgentSession {
    const events = new Channel<AgentEvent>();
    let codexSession: string | null = opts.resume ?? null;
    let first = true;
    let running: ReturnType<typeof execa> | null = null;
    let totalMs = 0;

    const runTurn = async (text: string) => {
      const prompt = first ? `${opts.instructions}\n\n---\n\n${text}` : text;
      first = false;
      const args = codexArgs(opts, codexSession, prompt);
      const started = Date.now();
      try {
        running = execa("codex", args, { reject: false, timeout: 3_600_000, env: opts.sandbox.env });
        let last = "";
        for await (const line of running.iterable()) {
          const evt = safeJson(String(line));
          if (!evt) continue;
          const id = findString(evt, ["session_id", "thread_id", "conversation_id"]);
          if (id && !codexSession) {
            codexSession = id;
            events.push({ type: "session", runtimeSessionId: id });
          }
          for (const e of rateLimits(evt)) events.push(e);
          const msg = findString(evt, ["text", "message", "last_agent_message"]);
          if (msg && /agent_message|message/.test(JSON.stringify(evt.type ?? evt.msg ?? ""))) {
            last = msg;
            events.push({ type: "text", text: msg });
          }
        }
        const result = await running;
        totalMs += Date.now() - started;
        events.push({
          type: "result",
          isError: result.exitCode !== 0,
          text: last || (result.exitCode === 0 ? "" : `codex exited with ${result.exitCode}`),
          costUsd: 0,
          durationMs: totalMs,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        });
      } catch (err) {
        events.push({ type: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        running = null;
      }
    };

    let chain = Promise.resolve();
    return {
      events,
      send: (text) => {
        chain = chain.then(() => runTurn(text));
      },
      interrupt: async () => {
        running?.kill("SIGINT");
      },
      close: () => {
        void chain.then(() => events.close());
      },
    };
  }
}

function safeJson(line: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(line);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Codex's JSON event shape has changed across versions: search a few known keys at any depth. */
function findString(obj: unknown, keys: string[], depth = 0): string | null {
  if (depth > 4 || typeof obj !== "object" || obj === null) return null;
  for (const k of keys) {
    const v = (obj as Record<string, unknown>)[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  for (const v of Object.values(obj)) {
    const found = findString(v, keys, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Codex reports plan limits as `rate_limits: { primary, secondary }`, each with `used_percent`, `window_minutes` and
 * `resets_in_seconds` (or `resets_at`). Mapped to the common shape: primary = session window, secondary = weekly.
 * Absent fields stay unknown; nothing is estimated.
 */
export function rateLimits(evt: unknown, now = Date.now()): Extract<AgentEvent, { type: "rate_limit" }>[] {
  const found = findObject(evt, "rate_limits");
  if (!found) return [];
  const out: Extract<AgentEvent, { type: "rate_limit" }>[] = [];
  for (const [key, window] of [
    ["primary", "session"],
    ["secondary", "weekly"],
  ] as const) {
    const w = found[key];
    if (typeof w !== "object" || w === null) continue;
    const r = w as Record<string, unknown>;
    const pct = typeof r.used_percent === "number" ? r.used_percent : null;
    const minutes = typeof r.window_minutes === "number" ? r.window_minutes : null;
    const resetsAt =
      typeof r.resets_at === "number"
        ? new Date(r.resets_at * 1000).toISOString()
        : typeof r.resets_in_seconds === "number"
          ? new Date(now + r.resets_in_seconds * 1000).toISOString()
          : null;
    out.push({
      type: "rate_limit",
      window,
      windowMinutes: minutes,
      utilizationPct: pct,
      resetsAt,
      rejected: false,
    });
  }
  return out;
}

function findObject(obj: unknown, key: string, depth = 0): Record<string, unknown> | null {
  if (depth > 5 || typeof obj !== "object" || obj === null) return null;
  const v = (obj as Record<string, unknown>)[key];
  if (typeof v === "object" && v !== null) return v as Record<string, unknown>;
  for (const child of Object.values(obj)) {
    const found = findObject(child, key, depth + 1);
    if (found) return found;
  }
  return null;
}
