import { Effort, type RuntimeId } from "@boros/shared";
import type { HostedInfo, RemoteSession, SupervisorClient, ToolHandler } from "@boros/supervisor";
import { z } from "zod";
import type { InspectorTool } from "../inspector/types";
import {
  type AgentEvent,
  type AgentSession,
  AVAILABILITY_CAUSES,
  type SessionSupervisor,
  type StartOptions,
} from "./types";

const Unavailable = z.enum(AVAILABILITY_CAUSES).optional();

const Usage = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadInputTokens: z.number(),
  cacheCreationInputTokens: z.number(),
  cacheCreation1hInputTokens: z.number(),
  reasoningOutputTokens: z.number().nullable(),
  webSearchRequests: z.number(),
});

/** A runtime event as the supervisor relays it: validated, as it crossed a process boundary. */
export const AgentEventSchema: z.ZodType<AgentEvent> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session"), runtimeSessionId: z.string() }),
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool"), name: z.string(), summary: z.string() }),
  z.object({ type: z.literal("process"), pid: z.number().int().positive() }),
  z.object({ type: z.literal("tool_output"), bytes: z.number().int().nonnegative() }),
  z.object({
    type: z.literal("llm_call"),
    call: Usage.extend({
      provider: z.string(),
      responseModel: z.string().nullable(),
      latencyMs: z.number().nullable(),
    }),
  }),
  z.object({
    type: z.literal("result"),
    isError: z.boolean(),
    text: z.string(),
    costUsd: z.number(),
    durationMs: z.number(),
    usage: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }),
    models: z
      .array(
        z.object({ provider: z.string(), model: z.string(), costUsd: z.number().nullable(), usage: Usage }),
      )
      .optional(),
    unavailable: Unavailable,
  }),
  z.object({
    type: z.literal("rate_limit"),
    window: z.enum(["session", "weekly"]),
    windowMinutes: z.number().nullable(),
    utilization: z.number().nullable(),
    resetsAt: z.string().nullable(),
    rejected: z.boolean(),
    source: z.string(),
  }),
  z.object({ type: z.literal("error"), message: z.string(), unavailable: Unavailable }),
]);

/**
 * Session options as the supervisor receives them from the heart. Inspector tools run in the heart's process: only
 * their names cross, and the supervisor relays the agent's calls to the attached heart (ADR 0058).
 */
export const WireOptionsSchema = z.object({
  cwd: z.string(),
  model: z.string(),
  effort: Effort.optional(),
  level: z.enum(["planner", "investigator", "executor"]),
  instructions: z.string(),
  readDirs: z.array(z.string()),
  skillDirs: z.array(z.string()),
  sandbox: z.object({
    writable: z.array(z.string()),
    readable: z.array(z.string()),
    deniedReads: z.array(z.string()),
    allowedDomains: z.array(z.string()),
    allowedCommands: z.array(z.string()),
    allowCommands: z.boolean(),
    env: z.record(z.string(), z.string()),
  }),
  resume: z.string().optional(),
  allowWebSearch: z.boolean(),
  inspectorTools: z.array(z.string()).optional(),
});
export type WireOptions = z.infer<typeof WireOptionsSchema>;

/** The options as they cross to the supervisor: inspector tools by name. */
export function toWire(opts: StartOptions): WireOptions {
  const { inspector, ...rest } = opts;
  return {
    ...rest,
    ...(inspector && inspector.length > 0 ? { inspectorTools: inspector.map((t) => t.name) } : {}),
  };
}

/** Answers a session's inspector calls with the heart's own tools; an unknown name is told, never thrown. */
function answering(inspector: InspectorTool[] | undefined): ToolHandler | undefined {
  if (!inspector || inspector.length === 0) return undefined;
  return async (tool, input) => {
    const found = inspector.find((t) => t.name === tool);
    return found ? found.handler(input) : `Unknown tool ${tool}.`;
  };
}

/**
 * Agent sessions run by the session supervisor, a process of their own (ADR 0058): a heart restart never stops
 * them, and the next heart attaches to them again. When the supervisor goes away, `onLost` is told; the next session
 * connects to a new supervisor.
 */
export class SupervisedSessions implements SessionSupervisor {
  private client: Promise<SupervisorClient> | null = null;
  private lostListeners: Array<(sessionIds: string[]) => void> = [];

  constructor(private readonly connect: () => Promise<SupervisorClient>) {}

  onLost(listener: (sessionIds: string[]) => void): void {
    this.lostListeners.push(listener);
  }

  start(sessionId: string, runtime: RuntimeId, opts: StartOptions): AgentSession {
    return agentOf(
      this.connection().then((c) => c.start(sessionId, runtime, toWire(opts), answering(opts.inspector))),
    );
  }

  attach(sessionId: string, inspector?: InspectorTool[]): AgentSession {
    return agentOf(this.connection().then((c) => c.attach(sessionId, answering(inspector))));
  }

  async hosted(): Promise<HostedInfo[]> {
    return (await (await this.connection()).hello()).sessions;
  }

  async discard(sessionId: string): Promise<void> {
    await (await this.connection()).closeSession(sessionId);
  }

  async protocol(): Promise<number> {
    const client = await this.connection();
    return client.protocol ?? (await client.hello()).protocol;
  }

  async shutdown(): Promise<void> {
    const client = this.client;
    this.client = null;
    // Without a connection there is no supervisor of this heart to stop (connecting could start one).
    const connected = client ? await client.catch(() => null) : null;
    await connected?.shutdown();
  }

  /** Leave the supervisor and its sessions running (the heart is stopping). */
  async disconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) (await client.catch(() => null))?.close();
  }

  private connection(): Promise<SupervisorClient> {
    if (this.client) return this.client;
    const client = this.connect().then(async (c) => {
      // The attach handshake agrees on a protocol version before any session: a supervisor this heart cannot speak
      // to is refused here, and its sessions report why.
      await c.hello().catch((e: unknown) => {
        c.close();
        throw e;
      });
      c.onLost((ids) => {
        if (this.client === client) this.client = null;
        for (const l of this.lostListeners) l(ids);
      });
      return c;
    });
    // A failed connection is tried again by the next session.
    client.catch(() => {
      if (this.client === client) this.client = null;
    });
    this.client = client;
    return client;
  }
}

/** An agent session over a remote one that may still be connecting. */
function agentOf(remote: Promise<RemoteSession>): AgentSession {
  const failed = (e: unknown): AgentEvent => ({
    type: "error",
    message: `the session supervisor is unavailable: ${e instanceof Error ? e.message : String(e)}`,
  });
  async function* events(): AsyncGenerator<AgentEvent> {
    let session: RemoteSession;
    try {
      session = await remote;
    } catch (e) {
      yield failed(e);
      return;
    }
    for await (const item of session.items) {
      // Asking for the item after the end acknowledges it: the supervisor then lets the session go.
      if (item.kind === "end") continue;
      if (item.kind === "failed") {
        yield { type: "error", message: item.message };
        continue;
      }
      const event = AgentEventSchema.safeParse(item.event);
      yield event.success
        ? event.data
        : { type: "error", message: `the supervisor relayed an invalid event: ${event.error.message}` };
    }
  }
  // A failure to connect already reaches the events; the calls below have nothing to add to it.
  const ignore = () => {};
  return {
    events: events(),
    send: (text) => {
      remote.then((s) => s.send(text), ignore);
    },
    interrupt: async () => {
      await (await remote).interrupt();
    },
    close: () => {
      remote.then((s) => s.close(), ignore);
    },
  };
}
