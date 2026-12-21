import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  type AgentRuntime,
  RUN_VERDICT_JSON_SCHEMA,
  type RunReport,
  type RunRequest,
} from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { argumentsFor, environmentFor } from "./args.ts";
import { ANSWER_FILE, CODEX_PROGRAM, INTERRUPT_GRACE_MS, SCHEMA_FILE } from "./constants.ts";
import { CodexObserver } from "./events.ts";

export type CodexParts = {
  /** The program to run. `codex`, unless a test puts another in its place. */
  readonly program?: string;
  /** Arguments that go before the ones of this adapter, for a program that is itself a script. */
  readonly leadingArgs?: readonly string[];
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Whether a run left no trace of work, as when the session it meant to pick up could not be found. */
function consumedNothing(report: RunReport): boolean {
  const { inputTokens, cacheReadTokens, outputTokens } = report.usage;
  return inputTokens + cacheReadTokens + outputTokens === 0;
}

/**
 * A runtime that carries out a run with the command line of Codex, one process per run. It runs
 * inside the process of the run, so it remembers nothing by itself: finding a run that already
 * happened is the job of whoever started that process.
 *
 * Codex says what a run consumed in tokens and gives no cost, so the cost of its runs is zero here
 * and a budget in money does not hold them.
 */
export class CodexRuntime implements AgentRuntime {
  private readonly program: string;
  private readonly leadingArgs: readonly string[];
  private readonly environment: Readonly<Record<string, string | undefined>>;

  constructor(parts: CodexParts = {}) {
    this.program = parts.program ?? CODEX_PROGRAM;
    this.leadingArgs = parts.leadingArgs ?? [];
    this.environment = parts.environment ?? process.env;
  }

  async resume(): Promise<undefined> {
    return undefined;
  }

  async start(request: RunRequest, stop?: AbortSignal): Promise<RunReport> {
    const report = await this.session(request, request.session, stop);
    // A session that could not be picked up left nothing. The run starts over in a new one, told everything.
    const lostSession =
      request.session !== undefined && report.ending.kind === "failed" && consumedNothing(report);
    return lostSession && !stop?.aborted ? this.session(request, undefined, stop) : report;
  }

  /** One process of Codex from its start to its end. `session` is the session it picks up, if any. */
  private async session(
    request: RunRequest,
    session: string | undefined,
    stop: AbortSignal | undefined,
  ): Promise<RunReport> {
    const scratch = mkdtempSync(join(tmpdir(), "boros-codex-"));
    const files = { schema: join(scratch, SCHEMA_FILE), answer: join(scratch, ANSWER_FILE) };
    writeFileSync(files.schema, JSON.stringify(RUN_VERDICT_JSON_SCHEMA));
    const told =
      session === undefined ? request.brief.opening : (request.brief.followUp ?? request.brief.opening);
    const observer = new CodexObserver(session);
    const startedAt = Date.now();
    try {
      const exitCode = await this.run(request, argumentsFor(request, files, session), told, observer, stop);
      return observer.report(read(files.answer), exitCode, Date.now() - startedAt);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { ending: { kind: "failed", why: `Codex could not be started: ${why}` }, usage: NO_USAGE };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** Runs Codex, feeds each line it prints to the observer, and answers its exit code. */
  private run(
    request: RunRequest,
    args: readonly string[],
    told: string,
    observer: CodexObserver,
    stop: AbortSignal | undefined,
  ): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.program, [...this.leadingArgs, ...args], {
        cwd: request.workspace.path,
        env: environmentFor(this.environment, request.environment),
        stdio: ["pipe", "pipe", "ignore"],
      });
      let lastResort: NodeJS.Timeout | undefined;
      const end = () => {
        // Asked to end, Codex says what it consumed so far. One that does not answer is ended.
        child.kill("SIGINT");
        lastResort = setTimeout(() => child.kill("SIGKILL"), INTERRUPT_GRACE_MS);
        lastResort.unref();
      };
      if (stop?.aborted) end();
      else stop?.addEventListener("abort", end, { once: true });

      createInterface({ input: child.stdout }).on("line", (line) => observer.see(line));
      child.once("error", reject);
      child.once("close", (exitCode) => {
        stop?.removeEventListener("abort", end);
        clearTimeout(lastResort);
        resolve(exitCode);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(told);
    });
  }
}
