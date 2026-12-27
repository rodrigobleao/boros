import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PROGRAM_OF_MUTATION_TOOL = fileURLToPath(new URL("../cli.ts", import.meta.url));

export function runMutationTool(args: readonly string[]) {
  const { BOROS_PATCH: _patch, CLAUDECODE: _agent, SANDBOX_RUNTIME: _sandbox, ...env } = process.env;
  const ended = spawnSync(process.execPath, [PROGRAM_OF_MUTATION_TOOL, ...args], { env, encoding: "utf8" });
  return { status: ended.status, printed: ended.stdout, usage: ended.stderr };
}

export function leaveOutTimeOfRound(printed: string): string {
  return printed.replace(/The round took \d+ s\./, "");
}
