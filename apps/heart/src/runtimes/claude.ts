import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Options, query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { execa } from "execa";
import { type AgentEvent, type AgentSession, Channel, type RuntimeAdapter, type StartOptions } from "./types";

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

export function claudeOptions(opts: StartOptions, pluginPath: string | null): Options {
  const allowed: string[] = [...TOOLS[opts.level]];
  if (opts.allowWebSearch) allowed.push("WebSearch", "WebFetch");
  return {
    cwd: opts.cwd,
    model: opts.model,
    additionalDirectories: opts.readDirs,
    // Load the repository's own CLAUDE.md, rules, skills and settings exactly like Claude Code does, but never
    // the user's personal ~/.claude: projects stay standard and work the same with or without boros.
    settingSources: ["project"],
    systemPrompt: { type: "preset", preset: "claude_code", append: opts.instructions },
    allowedTools: allowed,
    disallowedTools: opts.allowWebSearch ? [] : ["WebSearch", "WebFetch"],
    permissionMode: "dontAsk",
    plugins: pluginPath ? [{ type: "local", path: pluginPath }] : [],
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
  return Math.round((wall - utcMs) / 60_000);
}

/**
 * Claude's own refusal for quota ("You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)"), read here so
 * nothing outside this adapter knows its wording: the window, and the next time the reset clock time comes round in
 * the zone it names. Null when the text is not such a refusal.
 */
export function quotaRefusal(
  text: string,
  now: Date = new Date(),
): { window: "session" | "weekly"; resetsAt: string | null } | null {
  const hit = /you(?:'|’)ve hit your ([^·\n]*?)limit/i.exec(text);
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
    let at =
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute) -
      offset * 60_000;
    if (at <= now.getTime()) at += 24 * 3_600_000;
    return { window, resetsAt: new Date(at).toISOString() };
  } catch {
    return { window, resetsAt: null }; // an unknown zone name
  }
}

function toEvents(m: SDKMessage): AgentEvent[] {
  switch (m.type) {
    case "system":
      return "subtype" in m && m.subtype === "init"
        ? [{ type: "session", runtimeSessionId: m.session_id }]
        : [];
    case "assistant": {
      const out: AgentEvent[] = [];
      for (const block of m.message.content) {
        if (block.type === "text" && block.text.trim()) out.push({ type: "text", text: block.text });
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
      // In case the SDK sent no rejected rate_limit_event: the refusal reaches the heart in the common shape.
      const refusal = quotaRefusal(text);
      const refused: AgentEvent[] = refusal
        ? [
            {
              type: "rate_limit",
              window: refusal.window,
              windowMinutes: refusal.window === "session" ? 300 : 7 * 24 * 60,
              utilizationPct: 100,
              resetsAt: refusal.resetsAt,
              rejected: true,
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
    case "rate_limit_event": {
      const info = m.rate_limit_info;
      if (info.rateLimitType !== "five_hour" && info.rateLimitType !== "seven_day") return [];
      const session = info.rateLimitType === "five_hour";
      return [
        {
          type: "rate_limit",
          window: session ? "session" : "weekly",
          windowMinutes: session ? 300 : 7 * 24 * 60,
          utilizationPct: info.utilization ?? null,
          resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null,
          rejected: info.status === "rejected",
        },
      ];
    }
    default:
      return [];
  }
}

export class ClaudeAdapter implements RuntimeAdapter {
  readonly id = "claude" as const;

  constructor(private readonly mountRoot: string) {}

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
    const q = query({ prompt: input, options: claudeOptions(opts, plugin) });

    (async () => {
      try {
        for await (const m of q) for (const e of toEvents(m)) events.push(e);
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
