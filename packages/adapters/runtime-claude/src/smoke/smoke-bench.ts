import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, RUN_VERDICT_JSON_SCHEMA, type RunRequest } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";

export const TIME_LIMIT_MS = 300_000;
const COST_LIMIT_USD = 1;

export const SMOKE_STREAM = StreamIdSchema.parse("smoke");

export function createTemporaryFolder(name: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), `boros-${name}-`)));
}

export function removeTemporaryFolder(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
}

const failures: string[] = [];

export function check(what: string, holds: boolean): void {
  process.stdout.write(`${holds ? "ok  " : "FAIL"}  ${what}\n`);
  if (!holds) failures.push(what);
}

export function closeWithExitCodeOfChecks(): void {
  process.stdout.write(
    failures.length === 0 ? "\nAll checks hold.\n" : `\n${failures.length} checks failed.\n`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
}

type AskedOfAgent = Readonly<{ id: string; workspace: string; opening: string }>;

export function buildRunRequest(asked: AskedOfAgent, parts: Partial<RunRequest> = {}): RunRequest {
  return {
    run: { stream: SMOKE_STREAM, id: EffectIdSchema.parse(asked.id) },
    purpose: "implement",
    workspace: { stream: SMOKE_STREAM, path: asked.workspace },
    step: 0,
    attempt: 1,
    route: { runtime: "claude", model: "claude-sonnet-5-5", effort: "low" },
    instructions: asked.opening,
    brief: { opening: asked.opening },
    limits: { costUsd: COST_LIMIT_USD, timeoutMs: TIME_LIMIT_MS },
    isolation: IsolationSchema.parse({}),
    environment: {},
    access: "write",
    answer: RUN_VERDICT_JSON_SCHEMA,
    ...parts,
  };
}

/** Runs git, with no configuration of the machine, and answers what it printed. */
export function git(cwd: string, ...args: string[]): string {
  const env = { PATH: process.env["PATH"] ?? "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const identity = ["-c", "user.name=smoke", "-c", "user.email=smoke@localhost"];
  return execFileSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" }).trim();
}
