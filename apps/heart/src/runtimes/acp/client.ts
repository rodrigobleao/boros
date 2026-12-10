import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import type { SandboxPolicy } from "../../sandbox/policy";
import { isSessionToken } from "../../secrets/proxy";
import type { PermissionLevel } from "../types";
import { RPC_ERRORS, RpcError } from "./rpc";
import type { AcpSandbox } from "./sandbox";

/** What the client lets one ACP session do, from its sandbox policy and level. */
export interface ClientContext {
  sessionId: () => string | null;
  level: PermissionLevel;
  policy: SandboxPolicy;
  allowWebSearch: boolean;
  cwd: string;
  sandbox: AcpSandbox;
  /** The environment terminals start from (the agent's own, without the proxy variables the sandbox adds). */
  env: Record<string, string>;
}

/** A path resolved through its deepest existing folder, so a link cannot lead out of a folder. */
function realish(path: string): string {
  const abs = resolve(path);
  let probe = abs;
  while (!existsSync(probe)) {
    const up = dirname(probe);
    if (up === probe) return abs;
    probe = up;
  }
  const real = realpathSync(probe);
  return resolve(real, relative(probe, abs));
}

function within(path: string, dir: string): boolean {
  const rel = relative(realish(dir), realish(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function canRead(policy: SandboxPolicy, path: string): boolean {
  return isAbsolute(path) && !policy.deniedReads.some((d) => within(path, d));
}

/** Only executors write, and only inside the policy's writable folders. */
export function canWrite(level: PermissionLevel, policy: SandboxPolicy, path: string): boolean {
  return (
    level === "executor" &&
    isAbsolute(path) &&
    canRead(policy, path) &&
    policy.writable.some((d) => within(path, d))
  );
}

/** Planners and investigators get no terminal; executors only while the policy allows commands. */
export function canRunCommands(level: PermissionLevel, policy: SandboxPolicy): boolean {
  return level === "executor" && policy.allowCommands;
}

const ToolCall = z.object({
  toolCallId: z.string().optional(),
  title: z.string().nullish(),
  kind: z.string().nullish(),
  locations: z.array(z.object({ path: z.string() })).nullish(),
});
const PermissionRequest = z.object({
  sessionId: z.string(),
  toolCall: ToolCall,
  options: z.array(z.object({ optionId: z.string(), name: z.string().optional(), kind: z.string() })),
});

/**
 * Whether the policy allows a tool call the agent asks permission for (ACP tool kinds). Reads and searches outside
 * the denied paths are always allowed; fetching needs web access; editing, deleting and moving need an executor and
 * every location inside its writable folders; executing needs an executor. Any other kind is refused.
 */
export function permits(
  ctx: Pick<ClientContext, "level" | "policy" | "allowWebSearch">,
  call: z.infer<typeof ToolCall>,
): boolean {
  const paths = (call.locations ?? []).map((l) => l.path);
  switch (call.kind) {
    case "read":
    case "search":
      return paths.every((p) => canRead(ctx.policy, p));
    case "think":
      return true;
    case "fetch":
      return ctx.allowWebSearch;
    case "edit":
    case "delete":
    case "move":
      return paths.length > 0 && paths.every((p) => canWrite(ctx.level, ctx.policy, p));
    case "execute":
      return canRunCommands(ctx.level, ctx.policy);
    default:
      return false;
  }
}

/** The answer to `session/request_permission`: an allow option when the policy permits it, a reject one otherwise. */
export function permissionOutcome(
  ctx: Pick<ClientContext, "level" | "policy" | "allowWebSearch">,
  params: unknown,
): { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } } {
  const p = parse(PermissionRequest, params);
  const allowed = permits(ctx, p.toolCall);
  const prefer = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of prefer) {
    const option = p.options.find((o) => o.kind === kind);
    if (option) return { outcome: { outcome: "selected", optionId: option.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

function parse<T extends z.ZodType>(schema: T, params: unknown): z.infer<T> {
  const r = schema.safeParse(params);
  if (!r.success) throw new RpcError(RPC_ERRORS.invalidParams, `invalid params: ${r.error.message}`);
  return r.data;
}

const forbidden = (what: string) => new RpcError(RPC_ERRORS.forbidden, `boros sandbox: ${what}`);

const ReadFile = z.object({
  sessionId: z.string(),
  path: z.string(),
  line: z.number().int().min(1).nullish(),
  limit: z.number().int().min(0).nullish(),
});
const WriteFile = z.object({ sessionId: z.string(), path: z.string(), content: z.string() });
const CreateTerminal = z.object({
  sessionId: z.string(),
  command: z.string().min(1),
  args: z.array(z.string()).nullish(),
  env: z.array(z.object({ name: z.string(), value: z.string() })).nullish(),
  cwd: z.string().nullish(),
  outputByteLimit: z.number().int().min(0).nullish(),
});
const TerminalRef = z.object({ sessionId: z.string(), terminalId: z.string() });

interface Terminal {
  child: ChildProcess;
  output: Buffer;
  truncated: boolean;
  limit: number;
  exit: Promise<{ exitCode: number | null; signal: string | null }>;
  status: { exitCode: number | null; signal: string | null } | null;
}

/** 1 MB of output unless the agent asks for less. */
const DEFAULT_OUTPUT_LIMIT = 1_048_576;

/**
 * The client side of ACP for one session: file reads and writes and terminals, all checked against the session's
 * sandbox policy, terminals run inside the session's OS sandbox, and permission requests answered from the policy.
 * Any other method is answered with "method not found".
 */
export class AcpClient {
  private terminals = new Map<string, Terminal>();
  private nextTerminal = 1;

  constructor(private readonly ctx: ClientContext) {}

  async handle(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "session/request_permission":
        return permissionOutcome(this.ctx, params);
      case "fs/read_text_file":
        return this.readFile(parse(ReadFile, params));
      case "fs/write_text_file":
        return this.writeFile(parse(WriteFile, params));
      case "terminal/create":
        return this.createTerminal(parse(CreateTerminal, params));
      case "terminal/output": {
        const t = this.terminal(parse(TerminalRef, params));
        return {
          output: t.output.toString("utf8"),
          truncated: t.truncated,
          ...(t.status ? { exitStatus: t.status } : {}),
        };
      }
      case "terminal/wait_for_exit":
        return this.terminal(parse(TerminalRef, params)).exit;
      case "terminal/kill":
        this.terminal(parse(TerminalRef, params)).child.kill("SIGTERM");
        return null;
      case "terminal/release": {
        const ref = parse(TerminalRef, params);
        this.terminal(ref).child.kill("SIGTERM");
        this.terminals.delete(ref.terminalId);
        return null;
      }
      default:
        throw new RpcError(RPC_ERRORS.methodNotFound, `method not found: ${method}`);
    }
  }

  /** Kill every terminal still running (the session ends). */
  close(): void {
    for (const t of this.terminals.values()) t.child.kill("SIGKILL");
    this.terminals.clear();
  }

  private checkSession(sessionId: string): void {
    if (sessionId !== this.ctx.sessionId())
      throw new RpcError(RPC_ERRORS.invalidParams, `unknown session ${sessionId}`);
  }

  private readFile(p: z.infer<typeof ReadFile>): { content: string } {
    this.checkSession(p.sessionId);
    if (!canRead(this.ctx.policy, p.path)) throw forbidden(`${p.path} may not be read`);
    let content: string;
    try {
      content = readFileSync(p.path, "utf8");
    } catch (e) {
      throw new RpcError(
        RPC_ERRORS.internal,
        `cannot read ${p.path}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (p.line == null && p.limit == null) return { content };
    const lines = content.split("\n");
    const from = (p.line ?? 1) - 1;
    const to = p.limit == null ? lines.length : from + p.limit;
    return { content: lines.slice(from, to).join("\n") };
  }

  private writeFile(p: z.infer<typeof WriteFile>): null {
    this.checkSession(p.sessionId);
    if (!canWrite(this.ctx.level, this.ctx.policy, p.path))
      throw forbidden(
        this.ctx.level === "executor"
          ? `${p.path} is outside the session's writable folders`
          : `${this.ctx.level} sessions write no file`,
      );
    try {
      mkdirSync(dirname(p.path), { recursive: true });
      writeFileSync(p.path, p.content);
    } catch (e) {
      throw new RpcError(
        RPC_ERRORS.internal,
        `cannot write ${p.path}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return null;
  }

  private createTerminal(p: z.infer<typeof CreateTerminal>): { terminalId: string } {
    this.checkSession(p.sessionId);
    if (!canRunCommands(this.ctx.level, this.ctx.policy))
      throw forbidden(`${this.ctx.level} sessions run no command`);
    const cwd = p.cwd ?? this.ctx.cwd;
    if (!canRead(this.ctx.policy, cwd)) throw forbidden(`${cwd} may not be used as a working folder`);
    const launch = this.ctx.sandbox.wrap(p.command, p.args ?? []);
    const all = {
      ...this.ctx.env,
      ...Object.fromEntries((p.env ?? []).map((e) => [e.name, e.value])),
      // The policy's variables and the sandbox's proxy win over what the agent asks for.
      ...this.ctx.policy.env,
      ...launch.env,
    };
    // A session's API-key token is for the agent's own model calls (HEART-57): the commands it runs never get it.
    const env = Object.fromEntries(Object.entries(all).filter(([, v]) => !isSessionToken(v)));
    const child = spawn(launch.command, launch.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const t: Terminal = {
      child,
      output: Buffer.alloc(0),
      truncated: false,
      limit: p.outputByteLimit ?? DEFAULT_OUTPUT_LIMIT,
      status: null,
      exit: Promise.resolve({ exitCode: null, signal: null }),
    };
    const append = (chunk: Buffer) => {
      let out = Buffer.concat([t.output, chunk]);
      if (out.length > t.limit) {
        // Keep the end, as ACP asks, cut on a character boundary.
        let start = out.length - t.limit;
        while (start < out.length && ((out[start] ?? 0) & 0xc0) === 0x80) start++;
        out = out.subarray(start);
        t.truncated = true;
      }
      t.output = out;
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    t.exit = new Promise((done) => {
      child.on("error", (e) => {
        append(Buffer.from(`\n${p.command}: ${e.message}\n`));
        t.status = { exitCode: 127, signal: null };
        done(t.status);
      });
      child.on("close", (code, signal) => {
        t.status ??= { exitCode: code, signal };
        done(t.status);
      });
    });
    const id = `term-${this.nextTerminal++}`;
    this.terminals.set(id, t);
    return { terminalId: id };
  }

  private terminal(ref: z.infer<typeof TerminalRef>): Terminal {
    this.checkSession(ref.sessionId);
    const t = this.terminals.get(ref.terminalId);
    if (!t) throw new RpcError(RPC_ERRORS.invalidParams, `unknown terminal ${ref.terminalId}`);
    return t;
  }
}
