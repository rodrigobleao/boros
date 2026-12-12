import { type ChildProcess, spawn } from "node:child_process";
import type { AcpRuntimeConfig } from "@boros/shared";
import { execa } from "execa";
import { z } from "zod";
import { AcpClient } from "./acp/client";
import { JsonRpcConnection, RPC_ERRORS, RpcError } from "./acp/rpc";
import { type AcpSandbox, type AcpSandboxFactory, seatbeltSandbox } from "./acp/sandbox";
import {
  type AgentEvent,
  type AgentSession,
  type AvailabilityCause,
  Channel,
  type RuntimeAdapter,
  type RuntimeStatus,
  type StartOptions,
} from "./types";

/** The ACP protocol version this client speaks. */
export const ACP_PROTOCOL_VERSION = 1;

const InitializeResult = z.object({
  protocolVersion: z.number(),
  agentCapabilities: z.object({ loadSession: z.boolean().optional() }).passthrough().optional(),
});
const NewSessionResult = z.object({
  sessionId: z.string().min(1),
  models: z
    .object({
      currentModelId: z.string().optional(),
      availableModels: z.array(z.object({ modelId: z.string() }).passthrough()),
    })
    .nullish(),
});
const LoadSessionResult = z.object({ models: NewSessionResult.shape.models }).passthrough().nullish();

/** Token counts as ACP agents report them with a prompt's answer; absent fields are zero, never estimated. */
const Usage = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  thoughtTokens: z.number().nullish(),
  cachedReadTokens: z.number().nullish(),
  cachedWriteTokens: z.number().nullish(),
});
const PromptResult = z.object({
  stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]),
  usage: Usage.nullish(),
});

const ContentBlock = z.object({ type: z.string(), text: z.string().optional() }).passthrough();
const SessionUpdate = z.object({
  sessionId: z.string(),
  update: z.discriminatedUnion("sessionUpdate", [
    z.object({ sessionUpdate: z.literal("agent_message_chunk"), content: ContentBlock }),
    z.object({
      sessionUpdate: z.literal("tool_call"),
      toolCallId: z.string(),
      title: z.string().nullish(),
      kind: z.string().nullish(),
    }),
  ]),
});

/** What a failed request means for routing (ADR 0031): a login to redo, an agent that cannot be reached. */
function availabilityOf(e: unknown): AvailabilityCause | undefined {
  if (e instanceof RpcError && e.code === RPC_ERRORS.authRequired) return "auth";
  if (e instanceof RpcError && /context|too long|too many tokens/i.test(e.message)) return "context_overflow";
  if (e instanceof RpcError && /rate.?limit|quota|429/i.test(e.message)) return "rate_limit";
  if (!(e instanceof RpcError)) return "unreachable";
  return undefined;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface AcpAdapterOptions {
  /** The runtime's settings, read at every session start (`runtimes.acp`). */
  config: () => AcpRuntimeConfig;
  /** The OS sandbox the agent runs in: Seatbelt plus a domain proxy unless a test gives another. */
  sandbox?: AcpSandboxFactory;
}

/**
 * Runtime adapter for any agent that speaks the Agent Client Protocol over stdio (OpenCode: `opencode acp`). The
 * agent process runs inside boros's OS sandbox; the client methods it calls (files, terminals) and the permissions it
 * asks for are answered from the session's sandbox policy and level. Usage is reported only when the agent reports
 * it, never estimated.
 */
export class AcpAdapter implements RuntimeAdapter {
  readonly id = "acp" as const;

  /** The agent lists its models only once a session starts: "default" keeps its own choice. */
  catalogue() {
    return { supportsEffort: false, models: [{ id: "default", label: "Agent default" }] };
  }

  constructor(private readonly opts: AcpAdapterOptions) {}

  async status(): Promise<RuntimeStatus> {
    const [command] = this.opts.config().command;
    if (command === undefined) return { installed: false, version: null, detail: "no ACP agent command" };
    try {
      const { stdout } = await execa(command, ["--version"], { timeout: 15_000 });
      return { installed: true, version: stdout.trim(), detail: `${command} found` };
    } catch {
      return {
        installed: false,
        version: null,
        detail: `ACP agent \`${command}\` not found: install it (OpenCode: \`brew install opencode\`), then log in`,
      };
    }
  }

  start(opts: StartOptions): AgentSession {
    return new AcpSession(opts, this.opts.config(), this.opts.sandbox ?? seatbeltSandbox).session;
  }
}

class AcpSession {
  readonly events = new Channel<AgentEvent>();
  private child: ChildProcess | null = null;
  private conn: JsonRpcConnection | null = null;
  private client: AcpClient | null = null;
  private sandbox: AcpSandbox | null = null;
  private sessionId: string | null = null;
  /** While `session/load` replays history: its updates are not this turn's events. */
  private loading = false;
  private first = true;
  private text = "";
  private lastText = "";
  private stderr = "";
  private totalMs = 0;
  private closed = false;
  private readonly used = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private readonly ready: Promise<void>;
  private readonly sandboxReady: Promise<AcpSandbox>;

  constructor(
    private readonly opts: StartOptions,
    private readonly config: AcpRuntimeConfig,
    sandbox: AcpSandboxFactory,
  ) {
    this.sandboxReady = sandbox(opts.sandbox, config);
    this.ready = this.boot();
    // A failed start is reported by the first turn; it must not be an unhandled rejection meanwhile.
    this.ready.catch(() => {});
  }

  get session(): AgentSession {
    let chain = Promise.resolve();
    return {
      events: this.events,
      send: (text) => {
        chain = chain.then(() => this.turn(text));
      },
      interrupt: async () => {
        if (this.sessionId) this.conn?.notify("session/cancel", { sessionId: this.sessionId });
      },
      close: () => {
        void chain.then(() => this.shutdown());
      },
    };
  }

  private async boot(): Promise<void> {
    const executor = this.opts.level === "executor";
    this.sandbox = await this.sandboxReady;
    if (this.closed) throw new Error("the session was closed before its agent started");
    const [command, ...args] = this.config.command;
    if (command === undefined) throw new Error("runtimes.acp.command is empty");
    const launch = this.sandbox.wrap(command, args);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, this.config.env, this.opts.sandbox.env);
    const child = spawn(launch.command, launch.args, {
      cwd: this.opts.cwd,
      env: { ...env, ...launch.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr?.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString("utf8")).slice(-4000);
    });
    const client = new AcpClient({
      sessionId: () => this.sessionId,
      level: this.opts.level,
      policy: this.opts.sandbox,
      allowWebSearch: this.opts.allowWebSearch,
      cwd: this.opts.cwd,
      sandbox: this.sandbox,
      env,
    });
    this.client = client;
    if (!child.stdout || !child.stdin) throw new Error("the ACP agent has no stdio");
    const conn = new JsonRpcConnection(child.stdout, child.stdin, {
      request: (method, params) => client.handle(method, params),
      notification: (method, params) => this.notification(method, params),
      invalid: (line) => {
        this.stderr = `${this.stderr}\n[not JSON-RPC] ${line.slice(0, 200)}`.slice(-4000);
      },
    });
    this.conn = conn;
    child.on("error", (e) => conn.end(new Error(`cannot start ${command}: ${e.message}`)));
    child.on("exit", (code, signal) =>
      conn.end(new Error(`the ACP agent exited (${signal ?? `code ${code}`})${this.stderrTail()}`)),
    );
    child.stdin.on("error", (e) => conn.end(new Error(`cannot write to the ACP agent: ${e.message}`)));

    const init = InitializeResult.parse(
      await conn.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: executor },
          terminal: executor && this.opts.sandbox.allowCommands,
        },
        clientInfo: { name: "boros", version: "1" },
      }),
    );
    let models: z.infer<typeof NewSessionResult>["models"];
    if (this.opts.resume) {
      if (!init.agentCapabilities?.loadSession)
        throw new Error("the ACP agent cannot resume a session (no loadSession capability)");
      this.sessionId = this.opts.resume;
      this.loading = true;
      try {
        const loaded = LoadSessionResult.parse(
          await conn.request("session/load", {
            sessionId: this.opts.resume,
            cwd: this.opts.cwd,
            mcpServers: [],
          }),
        );
        models = loaded?.models;
      } finally {
        this.loading = false;
      }
      // A resumed session already holds boros's instructions.
      this.first = false;
    } else {
      const created = NewSessionResult.parse(
        await conn.request("session/new", { cwd: this.opts.cwd, mcpServers: [] }),
      );
      this.sessionId = created.sessionId;
      models = created.models;
    }
    this.events.push({ type: "session", runtimeSessionId: this.sessionId });
    await this.chooseModel(models);
  }

  /** The entry's model, when the agent lists the models it offers; "default" keeps the agent's own choice. */
  private async chooseModel(models: z.infer<typeof NewSessionResult>["models"]): Promise<void> {
    const wanted = this.opts.model;
    if (!models || wanted === "default" || models.currentModelId === wanted) return;
    if (!models.availableModels.some((m) => m.modelId === wanted))
      throw new Error(
        `the ACP agent does not offer the model ${wanted} (it offers ${models.availableModels.map((m) => m.modelId).join(", ")})`,
      );
    await this.conn?.request("session/set_model", { sessionId: this.sessionId, modelId: wanted });
  }

  private stderrTail(): string {
    const tail = this.stderr.trim().split("\n").slice(-5).join("\n");
    return tail ? `: ${tail}` : "";
  }

  private notification(method: string, params: unknown): void {
    if (method !== "session/update" || this.loading) return;
    const parsed = SessionUpdate.safeParse(params);
    if (!parsed.success || parsed.data.sessionId !== this.sessionId) return;
    const u = parsed.data.update;
    if (u.sessionUpdate === "agent_message_chunk") {
      if (u.content.type === "text" && u.content.text) this.text += u.content.text;
      return;
    }
    this.flush();
    this.events.push({ type: "tool", name: u.kind ?? "tool", summary: u.title ?? u.toolCallId });
  }

  /** The agent's text since the last tool call, as one message. */
  private flush(): void {
    if (this.text.trim() === "") {
      this.text = "";
      return;
    }
    this.lastText = this.text;
    this.events.push({ type: "text", text: this.text });
    this.text = "";
  }

  private async turn(text: string): Promise<void> {
    const started = Date.now();
    try {
      await this.ready;
    } catch (e) {
      const unavailable = e instanceof z.ZodError ? undefined : availabilityOf(e);
      this.events.push({
        type: "error",
        message: `the ACP agent did not start: ${message(e)}`,
        ...(unavailable ? { unavailable } : {}),
      });
      return;
    }
    const conn = this.conn;
    if (!conn || !this.sessionId) return;
    const dirs =
      this.opts.readDirs.length > 0
        ? `\n\nRead-only folders you may also read: ${this.opts.readDirs.join(", ")}`
        : "";
    const prompt = this.first ? `${this.opts.instructions}${dirs}\n\n---\n\n${text}` : text;
    this.first = false;
    this.lastText = "";
    try {
      const raw = await conn.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: prompt }],
      });
      this.flush();
      const result = PromptResult.parse(raw);
      const u = result.usage;
      if (u) {
        const cacheRead = u.cachedReadTokens ?? 0;
        const cacheWrite = u.cachedWriteTokens ?? 0;
        this.used.input += u.inputTokens;
        this.used.output += u.outputTokens;
        this.used.cacheRead += cacheRead;
        this.used.cacheWrite += cacheWrite;
        this.events.push({
          type: "llm_call",
          call: {
            provider: "acp",
            responseModel: this.opts.model === "default" ? null : this.opts.model,
            latencyMs: Date.now() - started,
            // ACP counts cache reads and writes apart from the input; the OpenTelemetry shape includes them.
            inputTokens: u.inputTokens + cacheRead + cacheWrite,
            outputTokens: u.outputTokens,
            cacheReadInputTokens: cacheRead,
            cacheCreationInputTokens: cacheWrite,
            cacheCreation1hInputTokens: 0,
            reasoningOutputTokens: u.thoughtTokens ?? null,
            webSearchRequests: 0,
          },
        });
      }
      this.totalMs += Date.now() - started;
      const refused = result.stopReason === "refusal";
      this.events.push({
        type: "result",
        isError: refused,
        text:
          this.lastText ||
          (result.stopReason === "end_turn" ? "" : `the agent stopped: ${result.stopReason}`),
        costUsd: 0,
        durationMs: this.totalMs,
        usage: { ...this.used },
      });
    } catch (e) {
      this.flush();
      const unavailable = e instanceof z.ZodError ? undefined : availabilityOf(e);
      this.events.push({
        type: "error",
        message: `ACP session/prompt failed: ${message(e)}`,
        ...(unavailable ? { unavailable } : {}),
      });
    }
  }

  private shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    this.client?.close();
    this.conn?.end(new Error("the session was closed"));
    this.child?.stdin?.end();
    this.child?.kill("SIGTERM");
    // The sandbox may still be starting: close it whenever it is ready.
    this.sandboxReady.then(
      (s) => s.close(),
      () => {},
    );
    this.events.close();
  }
}
