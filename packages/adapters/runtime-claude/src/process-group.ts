import { spawn } from "node:child_process";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

/**
 * Programs started each in a process group of its own, as the jobs start a run, so that ending the
 * group ends whatever the program started too. Ending only the program would leave its children.
 */
export class ProcessGroups {
  private readonly leaders: number[] = [];
  private ended = false;

  /** Starts a program as the leader of a new group, in the shape of `spawnClaudeCodeProcess`. */
  readonly spawn = (options: SpawnOptions): SpawnedProcess => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    // unobservable: types: a program that could not start has no id, and the kill of a group without one fails and is ignored as well.
    if (child.pid !== undefined) this.leaders.push(child.pid);
    // A program started after the end would be left behind: it is ended at once.
    if (this.ended) this.end();
    return child;
  };

  /** Ends every group at once. A group that is already gone is no error. */
  end(): void {
    this.ended = true;
    for (const leader of this.leaders.splice(0)) {
      try {
        process.kill(-leader, "SIGKILL");
      } catch {
        // The group ended by itself before.
      }
    }
  }
}
