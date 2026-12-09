import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";

/** JSON-RPC error codes the client answers with. */
export const RPC_ERRORS = {
  parse: -32700,
  invalidParams: -32602,
  methodNotFound: -32601,
  internal: -32603,
  /** ACP: the agent needs the user to log in first. */
  authRequired: -32000,
  /** Not allowed by the session's sandbox policy (application-defined range). */
  forbidden: -32001,
} as const;

/** An error a JSON-RPC peer returned, or one this side returns to it. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

const Id = z.union([z.number(), z.string()]);
const Message = z.object({
  jsonrpc: z.literal("2.0"),
  id: Id.nullish(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
});

export interface RpcHandlers {
  /** A request from the peer: resolve with the result, or throw an RpcError. */
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
  /** A line that is not a JSON-RPC message, kept for the error the session reports. */
  invalid(line: string): void;
}

/**
 * Newline-delimited JSON-RPC 2.0 over a pair of streams (the ACP stdio transport): both sides send requests and
 * notifications. Pending requests fail when the input ends.
 */
export class JsonRpcConnection {
  private nextId = 1;
  private pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private ended: Error | null = null;

  constructor(
    input: Readable,
    private readonly output: Writable,
    private readonly handlers: RpcHandlers,
  ) {
    const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
    lines.on("line", (line) => this.receive(line));
    lines.on("close", () => this.end(new Error("the agent closed its output")));
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.ended) return Promise.reject(this.ended);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.ended) this.write({ jsonrpc: "2.0", method, params });
  }

  /** Fail every pending request with this reason; later requests fail at once. */
  end(reason: Error): void {
    if (this.ended) return;
    this.ended = reason;
    for (const p of this.pending.values()) p.reject(reason);
    this.pending.clear();
  }

  private write(message: unknown): void {
    if (this.output.writable) this.output.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    if (line.trim() === "") return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.handlers.invalid(line);
      return;
    }
    const parsed = Message.safeParse(raw);
    if (!parsed.success) {
      this.handlers.invalid(line);
      return;
    }
    const m = parsed.data;
    if (m.method !== undefined) {
      if (m.id === undefined || m.id === null) this.handlers.notification(m.method, m.params);
      else void this.answer(m.id, m.method, m.params);
      return;
    }
    if (m.id === undefined || m.id === null) return;
    const waiter = this.pending.get(m.id);
    if (!waiter) return;
    this.pending.delete(m.id);
    if (m.error) waiter.reject(new RpcError(m.error.code, m.error.message, m.error.data));
    else waiter.resolve(m.result ?? null);
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.handlers.request(method, params);
      this.write({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (e) {
      const error =
        e instanceof RpcError
          ? { code: e.code, message: e.message }
          : { code: RPC_ERRORS.internal, message: e instanceof Error ? e.message : String(e) };
      this.write({ jsonrpc: "2.0", id, error });
    }
  }
}
