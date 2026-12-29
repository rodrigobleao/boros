import { type ChildProcess, spawn } from "node:child_process";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { saidBy } from "@boros/application";
import { failedWith } from "@boros/kernel";
import { LEADER_END_GRACE_MS } from "./constants.ts";

const GONE_CODE = "ESRCH";
const NOT_PERMITTED_CODE = "EPERM";
const NOT_STARTED = "The program was not started: the session that asked for it is over.";

type LeaderOfGroup = { readonly pid: number; readonly program: ChildProcess };

function endsWithinGrace(program: ChildProcess): Promise<boolean> {
  if (program.exitCode !== null || program.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const grace = setTimeout(() => resolve(false), LEADER_END_GRACE_MS);
    program.once("exit", () => {
      clearTimeout(grace);
      resolve(true);
    });
  });
}

async function endGroupOfLeader({ pid, program }: LeaderOfGroup): Promise<string[]> {
  try {
    process.kill(-pid, "SIGKILL");
    return [];
  } catch (failure) {
    if (failedWith(failure, GONE_CODE)) return [];
    // why: macOS answers EPERM, and not ESRCH, for a group whose only process ended and is not collected yet; held by "takes a group whose leader ends right after the system refused to end it for one that is gone"
    if (failedWith(failure, NOT_PERMITTED_CODE) && (await endsWithinGrace(program))) return [];
    return [`The programs of the process group ${pid} could not be ended: ${saidBy(failure)}.`];
  }
}

/**
 * Programs started each in a process group of its own, as the jobs start a run, so that ending the
 * group ends whatever the program started too. Ending only the program would leave its children.
 */
export class ProcessGroups {
  private readonly leaders: LeaderOfGroup[] = [];
  private ended = false;

  /** Starts a program as the leader of a new group, in the shape of `spawnClaudeCodeProcess`. */
  readonly spawn = (options: SpawnOptions): SpawnedProcess => {
    if (this.ended) throw new Error(NOT_STARTED);
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    if (child.pid !== undefined) this.leaders.push({ pid: child.pid, program: child });
    return child;
  };

  async end(): Promise<string[]> {
    this.ended = true;
    const told = await Promise.all(this.leaders.splice(0).map(endGroupOfLeader));
    return told.flat();
  }
}
