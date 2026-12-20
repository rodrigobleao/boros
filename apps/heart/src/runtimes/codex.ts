import { execa } from "execa";
import { z } from "zod";
import { availabilityCause } from "../sessions/availability";
import { codexInspector } from "./codex-inspector";
import { type AppServerConnect, readCodexLimits, spawnAppServer } from "./codex-limits";
import { readCodexModels } from "./codex-models";
import { CodexQuota, usageRefusal } from "./codex-quota";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type LlmCall,
  type LoginState,
  type QuotaReading,
  type RuntimeAdapter,
  type RuntimeStatus,
  type StartOptions,
} from "./types";

/** The effort levels Codex's `model_reasoning_effort` accepts; boros's `max` has no Codex equivalent. */
const CODEX_EFFORTS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh"]);

/** What `codex login status` prints, as a login state. */
function parseLogin(output: string, exitCode: number | undefined): { login: LoginState; detail: string } {
  if (exitCode === 1 && /^\s*not logged in\s*$/im.test(output))
    return { login: "signed_out", detail: "Not logged in" };
  if (exitCode === 0 && /^\s*logged in using ChatGPT\b/im.test(output))
    return { login: "chatgpt", detail: "Logged in using ChatGPT" };
  if (exitCode === 0 && /^\s*logged in using (?:an )?API key\b/im.test(output))
    return { login: "api_key", detail: "Logged in using an API key" };
  return {
    login: "unknown",
    detail: output.trim().split(/[\r\n]/)[0] || "`codex login status` printed nothing",
  };
}

/** Arguments of one `codex exec` turn, with the boros policy translated into Codex's own options. */
export function codexArgs(
  opts: StartOptions,
  session: string | null,
  prompt: string,
  inspector?: { command: string; args: string[] },
): string[] {
  const sandbox = opts.level === "executor" ? "workspace-write" : "read-only";
  const args = ["exec", "--json", "--sandbox", sandbox, "--skip-git-repo-check", "-C", opts.cwd];
  if (inspector)
    args.push(
      "-c",
      `mcp_servers.inspector.command=${JSON.stringify(inspector.command)}`,
      "-c",
      `mcp_servers.inspector.args=${JSON.stringify(inspector.args)}`,
      "-c",
      "mcp_servers.inspector.required=true",
    );
  // workspace-write already covers the working folder; every other writable path must be listed. JSON strings
  // and string arrays are valid TOML values.
  const extraRoots = opts.sandbox.writable.filter((p) => p !== opts.cwd);
  if (opts.level === "executor" && extraRoots.length > 0)
    args.push("-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(extraRoots)}`);
  // Set explicitly too: the user's Codex config may restrict what the shell inherits from the process.
  for (const [name, value] of Object.entries(opts.sandbox.env))
    args.push("-c", `shell_environment_policy.set.${name}=${JSON.stringify(value)}`);
  if (opts.model && opts.model !== "default") args.push("-m", opts.model);
  if (opts.effort && CODEX_EFFORTS.has(opts.effort))
    args.push("-c", `model_reasoning_effort=${JSON.stringify(opts.effort)}`);
  return session ? [...args, "resume", session, prompt] : [...args, prompt];
}

/**
 * Codex CLI adapter (spike S4). Each user message runs one non-interactive `codex exec` turn with JSON
 * events, resuming the same Codex session afterwards. Codex enforces the boros policy through its own
 * OS sandbox in `workspace-write` (executor) or `read-only` (planner/investigator) mode; `boros doctor`
 * must prove isolation before Codex may execute cards. Plan usage comes from the local app-server.
 */
export class CodexAdapter implements RuntimeAdapter {
  readonly id = "codex" as const;
  private readonly quota = new CodexQuota();

  /** `command` and `connect` are the Codex launcher and its app-server transport; tests pass stand-ins. */
  constructor(private readonly launch: { command?: string; connect?: AppServerConnect } = {}) {}

  catalogue() {
    return { supportsEffort: true, models: [{ id: "default", label: "Codex default" }] };
  }

  async status(): Promise<RuntimeStatus> {
    const command = this.launch.command ?? "codex";
    let version: string;
    try {
      const { stdout } = await execa(command, ["--version"], { timeout: 15_000 });
      version = stdout.trim();
    } catch {
      return {
        installed: false,
        version: null,
        detail: "Codex CLI not found: `brew install codex`, then `codex login`",
      };
    }
    const [login, listed] = await Promise.all([
      this.login(command),
      readCodexModels(this.launch.connect ?? spawnAppServer),
    ]);
    return {
      installed: true,
      version,
      detail: "Codex CLI found",
      login: login.login,
      loginDetail: login.detail,
      models: listed.models,
      modelsReason: listed.reason,
    };
  }

  /** The CLI's own answer: Codex's credential files are never read. */
  private async login(command: string): Promise<{ login: LoginState; detail: string }> {
    try {
      const r = await execa(command, ["login", "status"], { timeout: 15_000, reject: false, all: true });
      return parseLogin(r.all ?? "", r.exitCode);
    } catch {
      return { login: "unknown", detail: "`codex login status` failed" };
    }
  }

  /** The plan's windows from `codex app-server` (account/rateLimits/read): no model turn runs. */
  async readQuota(): Promise<QuotaReading> {
    const reading = await readCodexLimits(this.launch.connect);
    this.quota.observe(reading);
    return reading;
  }

  start(opts: StartOptions): AgentSession {
    const events = new Channel<AgentEvent>();
    let codexSession: string | null = opts.resume ?? null;
    let first = true;
    let running: ReturnType<typeof execa> | null = null;
    let totalMs = 0;
    let model: string | null = null;
    /** Session totals, as the result event carries them: input here leaves cache reads out. */
    const used = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const tokens = new CodexTokens();
    const report = (call: Omit<LlmCall, "responseModel">) => {
      used.input += call.inputTokens - call.cacheReadInputTokens;
      used.output += call.outputTokens;
      used.cacheRead += call.cacheReadInputTokens;
      events.push({ type: "llm_call", call: { ...call, responseModel: model } });
    };

    const runTurn = async (text: string) => {
      const held = this.quota.current();
      if (held) {
        events.push(held);
        events.push({
          type: "result",
          isError: true,
          text: "Codex usage limit reached",
          costUsd: 0,
          durationMs: 0,
          usage: { ...used },
        });
        return;
      }
      const prompt = first ? `${opts.instructions}\n\n---\n\n${text}` : text;
      first = false;
      const started = Date.now();
      let bridge: Awaited<ReturnType<typeof codexInspector>> | undefined;
      try {
        if (!opts.noTools && opts.inspector?.length) {
          bridge = await codexInspector(opts.inspector);
        }
        const args = codexArgs(opts, codexSession, prompt, bridge);
        running = execa(this.launch.command ?? "codex", args, {
          reject: false,
          stdin: "ignore",
          timeout: 3_600_000,
          env: opts.sandbox.env,
        });
        let last = "";
        let refused = false;
        // A model turn started once the model produced anything (a call, an item of any kind, a message, the turn's
        // end): before that, a failure is the runtime not opening (missing command, exit at startup), not the agent
        // failing.
        let modelTurn = false;
        for await (const line of running.iterable()) {
          const evt = safeJson(String(line));
          if (!evt) continue;
          refused ||= usageRefusal(evt);
          const id = findString(evt, ["session_id", "thread_id", "conversation_id"]);
          if (id && !codexSession) {
            codexSession = id;
            events.push({ type: "session", runtimeSessionId: id });
          }
          for (const e of rateLimits(evt)) events.push(e);
          model = findString(evt, ["model"]) ?? model;
          if (typeof evt.type === "string" && /^(item\.|turn\.completed)/.test(evt.type)) modelTurn = true;
          const call = tokens.read(evt);
          if (call) {
            modelTurn = true;
            report(call);
          }
          // Modern exec emits final text as a completed item, alongside shell and reasoning items.
          const item = evt.type === "item.completed" ? findObject(evt, "item") : null;
          if (item?.type === "agent_message" && typeof item.text === "string") {
            last = item.text;
            modelTurn = true;
            events.push({ type: "text", text: last });
          }
          const msg = findString(evt, ["text", "message", "last_agent_message"]);
          if (msg && /agent_message|message/.test(JSON.stringify(evt.type ?? evt.msg ?? ""))) {
            last = msg;
            modelTurn = true;
            events.push({ type: "text", text: msg });
          }
        }
        const result = await running;
        const quota =
          result.exitCode !== 0 && (refused || usageRefusal({ type: "error", message: result.stderr }));
        if (quota) events.push(await this.quota.refused(() => this.readQuota()));
        const rest = tokens.endTurn();
        if (rest) report(rest);
        totalMs += Date.now() - started;
        // A timeout or an interrupt is the turn being cut short, never the runtime failing to open.
        const cutShort = result.timedOut || result.isCanceled || Boolean(result.signal);
        // The command could not start (no exit code, or the shell's 126/127), or it said so on stderr; a bare non-zero
        // exit says nothing about opening and stays a crash of the agent.
        const wontOpen =
          result.exitCode === undefined ||
          result.exitCode === 126 ||
          result.exitCode === 127 ||
          availabilityCause(String(result.stderr ?? "")) === "unreachable";
        const notOpened = result.exitCode !== 0 && !quota && !modelTurn && !cutShort && wontOpen;
        const stderr = notOpened
          ? String(result.stderr || result.shortMessage || `codex exited with ${result.exitCode}`)
              .trim()
              .slice(-500)
          : "";
        events.push({
          type: "result",
          isError: result.exitCode !== 0,
          ...(notOpened ? { unavailable: "unreachable" as const } : {}),
          text: quota
            ? "Codex usage limit reached"
            : notOpened
              ? stderr
              : last || (result.exitCode === 0 ? "" : `codex exited with ${result.exitCode}`),
          costUsd: 0,
          durationMs: totalMs,
          usage: { ...used },
        });
      } catch (err) {
        tokens.endTurn();
        events.push({ type: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        running = null;
        await bridge?.close();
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

const CodexUsage = z.object({
  input_tokens: z.number(),
  cached_input_tokens: z.number().default(0),
  output_tokens: z.number(),
  reasoning_output_tokens: z.number().nullish(),
});

/**
 * Codex's token counts. `token_count` events report each call (`last_token_usage`); `turn.completed` reports only the
 * turn's total, which is used when no call was reported. Both count cached tokens inside the input and reasoning
 * inside the output.
 */
export class CodexTokens {
  private calls = 0;
  private total: Omit<LlmCall, "responseModel"> | null = null;
  /** The session total of the last call counted: Codex may send the same count twice. */
  private counted = "";

  /** The call an event completes, if it reports one. */
  read(evt: unknown): Omit<LlmCall, "responseModel"> | null {
    const last = usageOf(findObject(evt, "last_token_usage"));
    if (last) {
      const key = JSON.stringify(findObject(evt, "total_token_usage") ?? null);
      if (key !== "null" && key === this.counted) return null;
      this.counted = key;
      this.calls++;
      return last;
    }
    if ((evt as { type?: unknown } | null)?.type === "turn.completed")
      this.total = usageOf(findObject(evt, "usage"));
    return null;
  }

  /** The turn's total as one call, when its calls were not reported one by one. */
  endTurn(): Omit<LlmCall, "responseModel"> | null {
    const rest = this.calls === 0 ? this.total : null;
    this.calls = 0;
    this.total = null;
    return rest;
  }
}

function usageOf(raw: unknown): Omit<LlmCall, "responseModel"> | null {
  const parsed = CodexUsage.safeParse(raw);
  if (!parsed.success) return null;
  const u = parsed.data;
  return {
    provider: "openai",
    latencyMs: null,
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadInputTokens: u.cached_input_tokens,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    reasoningOutputTokens: u.reasoning_output_tokens ?? null,
    webSearchRequests: 0,
  };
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
 * `resets_in_seconds` (or `resets_at`). Mapped to the common shape: primary = session window, secondary = weekly,
 * the percentage as a fraction 0..1.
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
    // Codex reports a percentage (0..100): the common shape is a fraction.
    const utilization =
      typeof r.used_percent === "number" && Number.isFinite(r.used_percent)
        ? Math.min(1, Math.max(0, r.used_percent / 100))
        : null;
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
      utilization,
      resetsAt,
      rejected: false,
      source: "rate_limits",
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
