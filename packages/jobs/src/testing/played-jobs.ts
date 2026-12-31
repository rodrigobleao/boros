import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { type JobCommand, startJob } from "../control.ts";
import type { LostStart } from "../index.ts";
import { readJson } from "../job-files.ts";
import { jobOnMachineInMemory, sleep, table } from "./machine-in-memory.ts";
import { textOnceWritten, waitUntil } from "./sleepers.ts";

const PLAYS_JOB = fileURLToPath(new URL("./plays-job.mjs", import.meta.url));

export const endings = (lost: readonly LostStart[]) => lost.map(({ ending }) => ending);

function isThere(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return pid < 0;
  }
}

export function signal(pid: number, name: NodeJS.Signals = "SIGKILL"): void {
  if (pid > 0 && isThere(pid)) process.kill(pid, name);
}

export const exitWasHeard = (pid: number) => waitUntil(() => !isThere(pid));

export async function skipOnlyTheLongPause(ms: number): Promise<void> {
  if (ms < PAUSE_BEFORE_SECOND_LOOK_MS) await new Promise((resolve) => setTimeout(resolve, ms));
  const nowMs = performance.timeOrigin + performance.now();
  vi.setSystemTime(Math.max(Date.now(), nowMs) + ms);
}

export class PlayedJobs {
  root = "";
  dir = "";
  private pids: number[] = [];

  setUp(root: string): void {
    this.root = root;
    this.dir = join(root, "real");
    this.pids = [];
    this.showProcessesAsTheyAre();
    table.killGroup.mockImplementation((pid) => signal(pid));
    sleep.mockImplementation(skipOnlyTheLongPause);
  }

  showProcessesAsTheyAre(): void {
    table.startOf.mockImplementation(async (pid) => (isThere(pid) ? `tick ${pid}` : undefined));
    table.membersOf.mockImplementation(async (pid) => (isThere(pid) ? [{ pid, startedAtMs: 0 }] : []));
  }

  showProcessesAsGone(): void {
    table.startOf.mockImplementation(async () => undefined);
    table.membersOf.mockImplementation(async () => []);
  }

  endAll(): void {
    for (const pid of this.pids) signal(pid);
  }

  inFolder(name: string): string {
    return join(this.dir, name);
  }

  idOfThisStart(): string {
    return String(readJson(this.inFolder("spawned")));
  }

  command(manner: string, printed = ""): JobCommand {
    return { program: process.execPath, args: [PLAYS_JOB, this.dir, manner, printed] };
  }

  pidNoted(): number {
    return Number(Object(readJson(this.inFolder("start.json"))).pid);
  }

  private rememberPid(): number {
    const pid = this.pidNoted();
    this.pids.push(pid);
    return pid;
  }

  async play(manner: string, printed?: string, sharedStop?: string): Promise<{ pid: number; start: string }> {
    const shared = sharedStop === undefined ? {} : { sharedStop };
    await startJob(this.dir, { ...this.command(manner, printed), ...shared });
    return { pid: this.rememberPid(), start: this.idOfThisStart() };
  }

  async playOneThatNeverNamesItself(printed: string): Promise<{ pid: number; isNamed: Promise<void> }> {
    const isNamed = startJob(this.dir, this.command("never-names-itself", printed));
    await waitUntil(() => textOnceWritten(this.inFolder("output.log")).endsWith(printed));
    return { pid: this.rememberPid(), isNamed };
  }

  async recordWasKept(): Promise<void> {
    await waitUntil(() => textOnceWritten(this.inFolder("lost.json")) !== "");
  }
}

export function playedJobs(): PlayedJobs {
  const machine = jobOnMachineInMemory();
  const played = new PlayedJobs();
  beforeEach(() => played.setUp(machine.root));
  afterEach(() => played.endAll());
  return played;
}
