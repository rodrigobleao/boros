import { once } from "node:events";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { vi } from "vitest";

/**
 * A program that starts a child of its own, says the ids of both on its first line and never answers,
 * as a Claude Code that hangs would.
 */
const HANGS = [
  'const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
  'process.stdout.write(process.pid + " " + child.pid + "\\n");',
  "setInterval(() => {}, 1000);",
].join("\n");

/** How a program in `source` is asked of a spawn hook of the Agent SDK. */
export function nodeProgram(source: string): SpawnOptions {
  return {
    command: process.execPath,
    args: ["-e", source],
    env: { ...process.env },
    signal: new AbortController().signal,
  };
}

/** How a program that hangs is asked of a spawn hook of the Agent SDK. */
export function programThatHangs(): SpawnOptions {
  return nodeProgram(HANGS);
}

/** The signal that ended a program, once it has ended. */
export function exited(program: SpawnedProcess): Promise<NodeJS.Signals | null> {
  return new Promise((resolve) => {
    program.on("exit", (_code, signal) => resolve(signal));
  });
}

/** What a program said first, once it has said it. */
export async function saidFirst(stdout: Readable): Promise<string> {
  stdout.setEncoding("utf8");
  const [line] = await once(stdout, "data");
  return String(line).trim();
}

/** The ids of the program that hangs and of its child, once it has said them. */
export async function stillRunning(stdout: Readable): Promise<readonly number[]> {
  return (await saidFirst(stdout)).split(" ").map(Number);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until none of the processes is running. It has no bound: the time limit of the test is it. */
export async function untilEnded(pids: readonly number[]): Promise<void> {
  while (pids.some(isRunning)) await sleep(25);
}

const refusedGroups = new Map<number, string>();

export function refuseToEndGroup(group: number, code: string): void {
  refusedGroups.set(-group, code);
  if (vi.isMockFunction(process.kill)) return;
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    const refusal = refusedGroups.get(pid);
    if (refusal !== undefined) throw Object.assign(new Error(`kill ${refusal}`), { code: refusal });
    return kill(pid, signal);
  });
}

export function endGroupsLeft(): void {
  vi.restoreAllMocks();
  for (const group of refusedGroups.keys()) if (isRunning(group)) process.kill(group, "SIGKILL");
  refusedGroups.clear();
}
