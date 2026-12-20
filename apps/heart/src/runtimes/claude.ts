import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  createSdkMcpServer,
  type ModelUsage,
  type Options,
  query,
  type SDKMessage,
  type SDKPartialAssistantMessage,
  type SDKRateLimitInfo,
  type SDKUserMessage,
  type SdkMcpToolDefinition,
  type SpawnedProcess,
  type SpawnOptions,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { execa } from "execa";
import { type ZodRawShape, z } from "zod";
import type { InspectorTool } from "../inspector/types";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type LlmCall,
  type ModelTurnUsage,
  type QuotaReading,
  type RuntimeAdapter,
  type StartOptions,
} from "./types";

const PROVIDER = "anthropic";

const TOOLS = {
  planner: ["Read", "Glob", "Grep", "Skill", "TodoWrite"],
  investigator: ["Read", "Glob", "Grep", "Bash", "Skill"],
  executor: ["Read", "Glob", "Grep", "Write", "Edit", "Bash", "Skill", "TodoWrite"],
} as const;

/**
 * Mount boros's own control skills (brain/skills) as a local plugin, so a head has them without touching the
 * project repository (spike S3). The mount lives under ~/.boros/mounts and is rebuilt per session.
 */
export function mountSkills(mountRoot: string, sessionId: string, skillDirs: string[]): string | null {
  const dirs = skillDirs.filter((d) => existsSync(d));
  if (dirs.length === 0) return null;
  const root = join(mountRoot, sessionId);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  mkdirSync(join(root, "skills"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "boros", version: "1.0.0", description: "boros control skills" }, null, 2),
  );
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const link = join(root, "skills", entry.name);
      if (!existsSync(link)) symlinkSync(join(dir, entry.name), link, "dir");
    }
  }
  return root;
}

/** The in-process MCP server that carries boros's inspector tools (ADR 0049). */
export const INSPECTOR_SERVER = "inspector";

/** The name Claude knows an inspector tool by. */
export function inspectorToolName(name: string): string {
  return `mcp__${INSPECTOR_SERVER}__${name}`;
}

/** The inspector tools as the SDK's in-process MCP tools, answering with their text; only action tools write. */
export function inspectorDefinitions(tools: InspectorTool[]): Array<SdkMcpToolDefinition<ZodRawShape>> {
  return tools.map((t) =>
    tool(
      t.name,
      t.description,
      t.input.shape,
      async (args) => ({ content: [{ type: "text", text: await t.handler(args) }] }),
      { annotations: { readOnlyHint: t.readOnly !== false, destructiveHint: false, openWorldHint: false } },
    ),
  );
}

/** How long Claude keeps boros sessions' transcripts (days): about ten years, so a resume never finds them gone. */
export const TRANSCRIPT_DAYS = 3650;

/** Every built-in tool a tool-less session (StartOptions.noTools) is denied. */
const ALL_BUILTIN_TOOLS = [...new Set(Object.values(TOOLS).flat()), "WebSearch", "WebFetch"];

export function claudeOptions(opts: StartOptions, pluginPath: string | null): Options {
  const noTools = opts.noTools === true;
  const allowed: string[] = noTools ? [] : [...TOOLS[opts.level]];
  if (opts.allowWebSearch && !noTools) allowed.push("WebSearch", "WebFetch");
  const inspector = noTools ? [] : (opts.inspector ?? []);
  allowed.push(...inspector.map((t) => inspectorToolName(t.name)));
  return {
    cwd: opts.cwd,
    model: opts.model,
    ...(opts.effort ? { effort: opts.effort } : {}),
    additionalDirectories: opts.readDirs,
    // Load the repository's own CLAUDE.md, rules, skills and settings exactly like Claude Code does, but never
    // the user's personal ~/.claude: projects stay standard and work the same with or without boros.
    settingSources: ["project"],
    // A card resumes its session after a restart, even days later (HEART-22): keep transcripts far past Claude's
    // 30-day default. Passed as flag settings, so nothing is written into the project's repository.
    settings: { cleanupPeriodDays: TRANSCRIPT_DAYS },
    systemPrompt: { type: "preset", preset: "claude_code", append: opts.instructions },
    // Plain tool names only: no path rule ever grants Write or Edit under .claude/, which Claude Code keeps refusing
    // there. A card's scoped .claude/ files are written with a sandboxed shell command, as its brief says (boros#1328).
    allowedTools: allowed,
    disallowedTools: noTools ? ALL_BUILTIN_TOOLS : opts.allowWebSearch ? [] : ["WebSearch", "WebFetch"],
    permissionMode: "dontAsk",
    plugins: pluginPath ? [{ type: "local", path: pluginPath }] : [],
    ...(inspector.length > 0
      ? {
          mcpServers: {
            [INSPECTOR_SERVER]: createSdkMcpServer({
              name: INSPECTOR_SERVER,
              version: "1.0.0",
              tools: inspectorDefinitions(inspector),
            }),
          },
        }
      : {}),
    skills: "all",
    includePartialMessages: true,
    ...(opts.resume ? { resume: opts.resume } : {}),
    // The SDK replaces the environment instead of merging it, so the heart's own is spread first.
    ...(Object.keys(opts.sandbox.env).length > 0 ? { env: { ...process.env, ...opts.sandbox.env } } : {}),
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: opts.level !== "planner",
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: opts.sandbox.writable,
        denyRead: opts.sandbox.deniedReads,
      },
      network: { allowedDomains: opts.sandbox.allowedDomains, strictAllowlist: true },
    },
  };
}

/** Minutes to add to a UTC time to get the wall-clock time in a zone. */
function zoneOffsetMinutes(utcMs: number, zone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const n = (k: string) => Number(parts[k] ?? 0);
  const wall = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"));
  // The wall time is read to the minute: so is the instant it is compared with, or seconds skew the offset.
  return Math.round((wall - Math.floor(utcMs / 60_000) * 60_000) / 60_000);
}

/** Claude's windows, in minutes: the 5-hour session and the 7-day week. */
const WINDOW_MINUTES = { session: 300, weekly: 7 * 24 * 60 } as const;

/** How long after a reset clock time a refusal naming it is read as resetting now, when no setting says (FIX-253). */
export const DEFAULT_RESET_GRACE_MINUTES = 15;

/** How a refusal's reset clock time is read: the grace after it, and the last reset the runtime reported. */
export interface RefusalContext {
  /** A reset clock time passed less than this many minutes ago is read as now (`feast.quotaResetGraceMinutes`). */
  graceMinutes?: number;
  /** The last reset time of this window the runtime reported (its rate-limit events), if any. */
  lastResetAt?: string | null;
}

/**
 * Claude's own refusal for quota ("You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)"), read here so
 * nothing outside this adapter knows its wording: the window, and when it resets. Null when the text is not such a
 * refusal: the refusal must be the whole text (anchored and short), so a message that merely quotes the sentence is
 * never read as one.
 *
 * The refusal may also come wrapped in a failed context compaction (boros#1285): "Prompt is too long · automatic
 * compaction failed: You've hit your weekly limit · resets 9pm (America/Fortaleza)". The context did not overflow for
 * good: the compaction that would have made room was refused for quota, so it reads as the quota refusal it wraps.
 */
const MAX_REFUSAL_LENGTH = 200;

/** The wrapper a failed compaction puts around a quota refusal (boros#1285), anchored at the start of the text. */
const COMPACTION_WRAPPER = /^prompt is too long\s*[·:\u2013-]\s*automatic compaction failed:\s*/i;

/**
 * The whole of a wrapped refusal: the limit, then at most its reset clause ("· resets 9pm (America/Fortaleza)"), and
 * nothing after it, so an answer that starts with the sentence and goes on explaining it is the model's own text.
 */
const WRAPPED_REFUSAL =
  /^you(?:'|’)ve hit your [^·\n]*?limit(?:\s*·\s*resets\s+(?:[a-z]{3}\s+\d{1,2},?\s*)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm))?(?:\s*\([^()\n]*\))?)?\s*\.?$/i;

/** Whether the whole text is a quota refusal wrapped in a failed compaction: no model answers with exactly that. */
export function compactionRefusal(text: string): boolean {
  const trimmed = text.trim();
  if (!COMPACTION_WRAPPER.test(trimmed)) return false;
  return WRAPPED_REFUSAL.test(trimmed.replace(COMPACTION_WRAPPER, "")) && quotaRefusal(trimmed) !== null;
}

export function quotaRefusal(
  text: string,
  now: Date = new Date(),
  context: RefusalContext = {},
): { window: "session" | "weekly"; resetsAt: string | null } | null {
  const trimmed = text.trim().replace(COMPACTION_WRAPPER, "");
  if (trimmed.length > MAX_REFUSAL_LENGTH) return null;
  const hit = /^you(?:'|’)ve hit your ([^·\n]*?)limit\b[^\n]*$/i.exec(trimmed);
  if (!hit) return null;
  const window = /week|7-day/i.test(hit[1] ?? "") ? "weekly" : "session";
  const reset = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!reset) return { window, resetsAt: null };
  let hour = Number(reset[1]) % 12;
  if ((reset[3] ?? "").toLowerCase() === "pm") hour += 12;
  const minute = Number(reset[2] ?? 0);
  const zone = reset[4] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    const offset = zoneOffsetMinutes(now.getTime(), zone);
    const local = new Date(now.getTime() + offset * 60_000);
    const today =
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute) -
      offset * 60_000;
    const at = refusalReset(today, now.getTime(), WINDOW_MINUTES[window] * 60_000, context);
    return { window, resetsAt: at === null ? null : new Date(at).toISOString() };
  } catch {
    return { window, resetsAt: null }; // an unknown zone name
  }
}

/**
 * When a window named by a bare clock time resets (FIX-253). The refusal carries no date, so the clock time is
 * yesterday's, today's or tomorrow's. One that passed within the grace minutes, or that lies within a window's
 * length of the last reset the runtime reported, is the reset happening now: the provider has not caught up yet, so
 * the work is tried again shortly, never a day later. Otherwise the reset is the occurrence still ahead, as long as it
 * lies within one window's length (no window resets later than that); beyond it the time is unknown (null), and the
 * work tries again every `feast.quotaRetryMinutes`.
 */
function refusalReset(today: number, now: number, windowMs: number, context: RefusalContext): number | null {
  const day = 24 * 3_600_000;
  const graceMs = (context.graceMinutes ?? DEFAULT_RESET_GRACE_MINUTES) * 60_000;
  const last = context.lastResetAt ? Date.parse(context.lastResetAt) : Number.NaN;
  const candidates = [today - day, today, today + day];
  for (const at of candidates) {
    if (at > now) continue;
    if (now - at <= graceMs) return now;
    // Only a reset that already came can be the one happening now: a reported reset still ahead is the next one.
    if (Number.isFinite(last) && last <= now && Math.abs(at - last) <= windowMs && now - at <= windowMs)
      return now;
  }
  const ahead = candidates.find((at) => at > now);
  return ahead !== undefined && ahead - now <= windowMs ? ahead : null;
}

/** What reading a refusal needs from the stream it came on: the clock, and the context of each window. */
interface RefusalReading {
  now: Date;
  context: (window: "session" | "weekly") => RefusalContext;
}

function toEvents(m: SDKMessage, reading?: RefusalReading): AgentEvent[] {
  switch (m.type) {
    case "system":
      return "subtype" in m && m.subtype === "init"
        ? [{ type: "session", runtimeSessionId: m.session_id }]
        : [];
    case "assistant": {
      const out: AgentEvent[] = [];
      // Claude Code delivers its own refusal as an assistant message too: it is no answer of the model's, and the
      // turn's result reports it as a used-up window (boros#1285).
      const synthetic = m.error !== undefined || m.message.model === "<synthetic>";
      const refusal = (text: string) => compactionRefusal(text) || (synthetic && quotaRefusal(text) !== null);
      for (const block of m.message.content) {
        if (block.type === "text" && block.text.trim() && !refusal(block.text))
          out.push({ type: "text", text: block.text });
        if (block.type === "tool_use") {
          const input = JSON.stringify(block.input ?? {});
          out.push({
            type: "tool",
            name: block.name,
            summary: input.length > 160 ? `${input.slice(0, 160)}…` : input,
          });
        }
      }
      return out;
    }
    case "result": {
      const usage = Object.values(m.modelUsage ?? {}).reduce(
        (a, u) => ({
          input: a.input + u.inputTokens,
          output: a.output + u.outputTokens,
          cacheRead: a.cacheRead + u.cacheReadInputTokens,
          cacheWrite: a.cacheWrite + u.cacheCreationInputTokens,
        }),
        { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      );
      const text = m.subtype === "success" ? m.result : `error: ${m.subtype}`;
      // In case the SDK sent no rejected rate_limit_event: the refusal reaches the heart in the common shape. Only an
      // error result can be a refusal: the text of a successful turn is the model's, which may quote the sentence. A
      // refusal wrapped in a failed compaction is the whole text, whatever the result says (boros#1285).
      const refusal = m.is_error || compactionRefusal(text) ? readRefusal(text, reading) : null;
      const refused: AgentEvent[] = refusal
        ? [
            {
              type: "rate_limit",
              window: refusal.window,
              windowMinutes: WINDOW_MINUTES[refusal.window],
              utilization: 1,
              resetsAt: refusal.resetsAt,
              rejected: true,
              source: "refusal",
            },
          ]
        : [];
      return [
        ...refused,
        {
          type: "result",
          isError: m.is_error || refusal !== null,
          text,
          costUsd: m.total_cost_usd, // cumulative for the session: the heart keeps the latest
          durationMs: m.duration_ms,
          usage,
        },
      ];
    }
    case "rate_limit_event":
      return rateLimitEvent(m.rate_limit_info);
    default:
      return [];
  }
}

/** A refusal read with its window's context: the window is known only once the text is read. */
function readRefusal(text: string, reading?: RefusalReading): ReturnType<typeof quotaRefusal> {
  const first = quotaRefusal(text, reading?.now);
  if (!first || !reading) return first;
  return quotaRefusal(text, reading.now, reading.context(first.window));
}

/**
 * Claude's `rate_limit_event` in the common shape. Its `utilization` is a fraction 0..1, but some CLI versions sent
 * a percentage: a value above 1 is read as one, so both scales give the same fraction.
 */
export function rateLimitEvent(info: SDKRateLimitInfo): Extract<AgentEvent, { type: "rate_limit" }>[] {
  if (info.rateLimitType !== "five_hour" && info.rateLimitType !== "seven_day") return [];
  const session = info.rateLimitType === "five_hour";
  const raw = info.utilization;
  const utilization =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(1, Math.max(0, raw > 1 ? raw / 100 : raw))
      : null;
  return [
    {
      type: "rate_limit",
      window: session ? "session" : "weekly",
      windowMinutes: session ? 300 : 7 * 24 * 60,
      utilization,
      resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null,
      rejected: info.status === "rejected",
      source: "rate_limit_event",
    },
  ];
}

interface OpenCall {
  model: string;
  startedAt: number;
  ttftMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  reasoning: number | null;
  webSearches: number;
}

interface ModelTotal {
  costUsd: number;
  costKnown: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  reasoning: number | null;
  webSearches: number;
}

function totalOf(u: ModelUsage): ModelTotal {
  return {
    costUsd: u.costUSD,
    // "unknown": the SDK found no price for the model and guessed with another one's.
    costKnown: u.costBasis !== "unknown",
    input: u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
    output: u.outputTokens,
    cacheRead: u.cacheReadInputTokens,
    cacheWrite: u.cacheCreationInputTokens,
    cacheWrite1h: u.cacheCreationEphemeral1hInputTokens ?? 0,
    reasoning: u.thinkingTokens ?? null,
    webSearches: u.webSearchRequests,
  };
}

/**
 * Turns one Claude session's stream into vendor-neutral events. Each model call is read from its stream events; the
 * result's per-model totals grow over the session, so each turn reports what they grew by.
 */
export class ClaudeStream {
  /** Calls being streamed, by the tool use they run under ("" for the main loop). */
  private open = new Map<string, OpenCall>();
  private totals = new Map<string, ModelTotal>();
  /** A resumed session's first totals include earlier turns, so they only set where counting starts. */
  private baselineOnly: boolean;
  /** The last reset time each window's rate-limit events reported: a refusal's clock time is read against it. */
  private lastReset: Record<"session" | "weekly", string | null> = { session: null, weekly: null };
  private readonly graceMinutes: () => number;

  constructor(
    opts: { resumed?: boolean; graceMinutes?: () => number } = {},
    private readonly now: () => number = Date.now,
  ) {
    this.baselineOnly = opts.resumed ?? false;
    this.graceMinutes = opts.graceMinutes ?? (() => DEFAULT_RESET_GRACE_MINUTES);
  }

  translate(m: SDKMessage): AgentEvent[] {
    if (m.type === "stream_event") return this.stream(m);
    if (m.type !== "result") {
      const events = toEvents(m);
      for (const e of events)
        if (e.type === "rate_limit" && e.resetsAt) this.lastReset[e.window] = e.resetsAt;
      return events;
    }
    // A call cut mid-response never says it stopped.
    const cut = [...this.open.keys()].flatMap((key) => this.finish(key));
    const models = this.turnTotals(m.modelUsage ?? {});
    const reading: RefusalReading = {
      now: new Date(this.now()),
      context: (window) => ({ graceMinutes: this.graceMinutes(), lastResetAt: this.lastReset[window] }),
    };
    return [...cut, ...toEvents(m, reading).map((e) => (e.type === "result" ? { ...e, models } : e))];
  }

  private stream(m: SDKPartialAssistantMessage): AgentEvent[] {
    const key = m.parent_tool_use_id ?? "";
    const event = m.event;
    if (event.type === "message_start") {
      const u = event.message.usage;
      this.open.set(key, {
        model: event.message.model,
        startedAt: this.now(),
        ttftMs: m.ttft_ms ?? 0,
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        reasoning: u.output_tokens_details?.thinking_tokens ?? null,
        webSearches: u.server_tool_use?.web_search_requests ?? 0,
      });
    } else if (event.type === "message_delta") {
      const call = this.open.get(key);
      if (!call) return [];
      const u = event.usage;
      call.input = u.input_tokens ?? call.input;
      call.output = u.output_tokens;
      call.cacheRead = u.cache_read_input_tokens ?? call.cacheRead;
      call.cacheWrite = u.cache_creation_input_tokens ?? call.cacheWrite;
      call.reasoning = u.output_tokens_details?.thinking_tokens ?? call.reasoning;
      call.webSearches = u.server_tool_use?.web_search_requests ?? call.webSearches;
    } else if (event.type === "message_stop") return this.finish(key);
    return [];
  }

  private finish(key: string): AgentEvent[] {
    const c = this.open.get(key);
    if (!c) return [];
    this.open.delete(key);
    const call: LlmCall = {
      provider: PROVIDER,
      responseModel: c.model,
      latencyMs: Math.round(this.now() - c.startedAt + c.ttftMs),
      inputTokens: c.input + c.cacheRead + c.cacheWrite,
      outputTokens: c.output,
      cacheReadInputTokens: c.cacheRead,
      cacheCreationInputTokens: c.cacheWrite,
      cacheCreation1hInputTokens: c.cacheWrite1h,
      reasoningOutputTokens: c.reasoning,
      webSearchRequests: c.webSearches,
    };
    return [{ type: "llm_call", call }];
  }

  private turnTotals(usage: Record<string, ModelUsage>): ModelTurnUsage[] {
    const out: ModelTurnUsage[] = [];
    for (const [model, reported] of Object.entries(usage)) {
      const total = totalOf(reported);
      // A crashed turn may report zeros: keep counting from the last real totals.
      if (total.input === 0 && total.output === 0 && total.costUsd === 0) continue;
      const known = this.totals.get(model);
      // Totals that shrank were reset by the runtime: all of them are new.
      const before = known && known.input <= total.input && known.output <= total.output ? known : null;
      this.totals.set(model, total);
      if (this.baselineOnly) continue;
      const grew = (pick: (t: ModelTotal) => number) =>
        Math.max(0, pick(total) - (before ? pick(before) : 0));
      const turn: ModelTurnUsage = {
        provider: PROVIDER,
        model,
        costUsd: total.costKnown ? grew((t) => t.costUsd) : null,
        usage: {
          inputTokens: grew((t) => t.input),
          outputTokens: grew((t) => t.output),
          cacheReadInputTokens: grew((t) => t.cacheRead),
          cacheCreationInputTokens: grew((t) => t.cacheWrite),
          cacheCreation1hInputTokens: grew((t) => t.cacheWrite1h),
          reasoningOutputTokens: total.reasoning === null ? null : grew((t) => t.reasoning ?? 0),
          webSearchRequests: grew((t) => t.webSearches),
        },
      };
      if (turn.usage.inputTokens > 0 || turn.usage.outputTokens > 0 || (turn.costUsd ?? 0) > 0)
        out.push(turn);
    }
    if (Object.keys(usage).length > 0) this.baselineOnly = false;
    return out;
  }
}

/**
 * Start Claude Code as the SDK would, keeping its process at hand (HEART-122). Its stderr goes to this process's own,
 * so a runtime that cannot start still leaves its words in the heart's (or the session supervisor's) log.
 */
export function spawnClaude(o: SpawnOptions): SpawnedProcess & { pid?: number } {
  return spawn(o.command, o.args, {
    cwd: o.cwd,
    env: o.env,
    signal: o.signal,
    stdio: ["pipe", "pipe", "inherit"],
  });
}

/**
 * The Agent SDK's control request behind Claude Code's `/usage` (boros#1300). It is experimental: the SDK says its name
 * will change once it is stable, so only this adapter names it, and a missing method is a reader failure, never a
 * crash.
 */
const USAGE_METHOD = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET" as const;

/**
 * Asks Claude Code for its plan's usage and returns the raw answer; the adapter validates it. When `signal` aborts, the
 * call stops what it started and rejects.
 */
export type ClaudeUsageCall = (signal?: AbortSignal) => Promise<unknown>;

/** The reader's failures, each with one stable message, so the heart warns once per cause. */
export const CLAUDE_QUOTA_ERRORS = {
  missing: "the Claude Agent SDK has no usage method (it was renamed or removed)",
  malformed: "Claude Code answered the usage request with an unknown shape",
} as const;

/**
 * Ask a live Claude Code query for its plan's usage, skipping the transcript scan it does not need. Throws when the
 * SDK no longer has the method.
 */
export async function usageOf(q: object): Promise<unknown> {
  const call: unknown = (q as Record<string, unknown>)[USAGE_METHOD];
  if (typeof call !== "function") throw new Error(CLAUDE_QUOTA_ERRORS.missing);
  return await (call as (opts: { skipBehaviors: boolean }) => Promise<unknown>).call(q, {
    skipBehaviors: true,
  });
}

/**
 * The real usage call: it starts a Claude Code process in streaming-input mode and never sends it a message, so no
 * model turn runs; the usage request is a control request the process answers once initialized, from the plan's usage
 * endpoint. Then the process is closed, also when `signal` aborts first (the heart gave up on the read). It loads no
 * project settings and writes no transcript.
 */
export function usageCallWith(startQuery: typeof query): ClaudeUsageCall {
  return async (signal) => {
    signal?.throwIfAborted();
    const abortController = new AbortController();
    const input = new Channel<SDKUserMessage>();
    const q = startQuery({
      prompt: input,
      options: {
        settingSources: [],
        persistSession: false,
        allowedTools: [],
        permissionMode: "dontAsk",
        abortController,
      },
    });
    const close = () => {
      input.close();
      q.close();
      abortController.abort();
    };
    // The heart gave up on the read: the process goes at once, not when (if ever) it answers.
    signal?.addEventListener("abort", close, { once: true });
    try {
      return await Promise.race([usageOf(q), aborted(signal)]);
    } finally {
      signal?.removeEventListener("abort", close);
      close();
    }
  };
}

/** The usage call on the SDK's own `query`. */
export const liveUsageCall: ClaudeUsageCall = usageCallWith(query);

/** Rejects once `signal` aborts (never without one), with its reason. */
function aborted(signal?: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    if (!signal) return;
    const fail = () =>
      reject(signal.reason instanceof Error ? signal.reason : new Error("the usage read was abandoned"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

const UsageWindowAnswer = z
  .object({ utilization: z.number().nullable(), resets_at: z.string().nullable() })
  .nullish();

const UsageAnswer = z.object({
  rate_limits_available: z.boolean(),
  rate_limits: z.object({ five_hour: UsageWindowAnswer, seven_day: UsageWindowAnswer }).nullable(),
});

function usageWindow(w: z.infer<typeof UsageWindowAnswer>, minutes: number): QuotaReading["session"] {
  if (!w) return null;
  const resets = w.resets_at === null ? Number.NaN : Date.parse(w.resets_at);
  return {
    // Already a percentage 0..100, as QuotaWindowReading wants.
    usedPct: w.utilization,
    windowMinutes: minutes,
    resetsAt: Number.isFinite(resets) ? new Date(resets).toISOString() : null,
  };
}

/** Claude's usage answer in the vendor-neutral shape: no plan limits (API key, Bedrock…) reads as both unknown. */
export function claudeQuota(raw: unknown): QuotaReading {
  const parsed = UsageAnswer.safeParse(raw);
  if (!parsed.success) throw new Error(CLAUDE_QUOTA_ERRORS.malformed);
  const { rate_limits_available, rate_limits } = parsed.data;
  if (!rate_limits_available || rate_limits === null) return { session: null, weekly: null };
  return {
    session: usageWindow(rate_limits.five_hour, WINDOW_MINUTES.session),
    weekly: usageWindow(rate_limits.seven_day, WINDOW_MINUTES.weekly),
  };
}

export class ClaudeAdapter implements RuntimeAdapter {
  readonly id = "claude" as const;

  catalogue() {
    return {
      supportsEffort: true,
      models: [
        { id: "claude-fable-5-2", label: "Fable 5.2" },
        { id: "claude-opus-5-5", label: "Opus 5.5" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5" },
      ],
    };
  }

  constructor(
    private readonly mountRoot: string,
    /** `feast.quotaResetGraceMinutes`, read when a refusal comes (FIX-253); the default without settings. */
    private readonly graceMinutes: () => number = () => DEFAULT_RESET_GRACE_MINUTES,
    /** How the plan's usage is asked for (boros#1300): the live SDK call, or a stub in tests. */
    private readonly usage: ClaudeUsageCall = liveUsageCall,
  ) {}

  /**
   * The plan's 5-hour and 7-day windows, read without a model turn (ADR 0055, boros#1300). Throws when the SDK has no
   * usage method or the answer has an unknown shape; the heart then keeps its previous reading.
   */
  async readQuota(signal?: AbortSignal): Promise<QuotaReading> {
    return claudeQuota(await this.usage(signal));
  }

  async status() {
    try {
      const { stdout } = await execa("claude", ["--version"], { timeout: 15_000 });
      return { installed: true, version: stdout.trim(), detail: "Claude Code found" };
    } catch {
      return {
        installed: false,
        version: null,
        detail: "Claude Code not found: install it and run `claude` once to log in",
      };
    }
  }

  start(opts: StartOptions): AgentSession {
    const input = new Channel<SDKUserMessage>();
    const events = new Channel<AgentEvent>();
    const plugin = mountSkills(this.mountRoot, basename(opts.cwd) + Date.now(), opts.skillDirs);
    const q = query({
      prompt: input,
      options: {
        ...claudeOptions(opts, plugin),
        // The agent's own process, for the session supervision (HEART-122): its tools run under it.
        spawnClaudeCodeProcess: (o) => {
          const child = spawnClaude(o);
          if (child.pid !== undefined) events.push({ type: "process", pid: child.pid });
          return child;
        },
      },
    });

    const stream = new ClaudeStream({ resumed: opts.resume !== undefined, graceMinutes: this.graceMinutes });
    (async () => {
      try {
        for await (const m of q) for (const e of stream.translate(m)) events.push(e);
      } catch (err) {
        events.push({ type: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        events.close();
      }
    })();

    return {
      events,
      send: (text) =>
        input.push({
          type: "user",
          message: { role: "user", content: text },
          parent_tool_use_id: null,
        } as SDKUserMessage),
      interrupt: async () => {
        await q.interrupt();
      },
      close: () => {
        input.close();
      },
    };
  }
}
