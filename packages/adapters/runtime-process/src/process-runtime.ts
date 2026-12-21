import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type AgentRuntime,
  type EffectRef,
  type RunReport,
  RunReportSchema,
  type RunRequest,
} from "@boros/application";
import { type JobCommand, startJob, waitForJob } from "@boros/jobs";
import { REQUEST_FILE } from "./constants.ts";
import { writeRequest } from "./run-folder.ts";

/**
 * A runtime that carries out each run in a process of its own. The process goes on if boros dies,
 * and leaves its report in the folder of the run. So a run that boros asks for again is found: one
 * that ended answers at once, one still under way is waited for, and nothing is paid twice.
 */
export class ProcessRuntime implements AgentRuntime {
  private readonly runsDir: string;
  private readonly runner: (dir: string) => JobCommand;
  private readonly pollMs: number | undefined;

  /**
   * `runsDir` holds a folder per stream, and in it one per run. `runner` says how to start the
   * process that carries out the run whose folder it is given.
   */
  constructor(runsDir: string, runner: (dir: string) => JobCommand, pollMs?: number) {
    this.runsDir = resolve(runsDir);
    this.runner = runner;
    this.pollMs = pollMs;
  }

  /** Where a run keeps what was asked, what it printed and its report. */
  folderOf(run: EffectRef): string {
    return join(this.runsDir, run.stream, run.id);
  }

  async resume(run: EffectRef): Promise<RunReport | undefined> {
    const end = await waitForJob(this.folderOf(run), this.pollMs);
    if (end.state !== "ended") return undefined;
    const report = RunReportSchema.safeParse(end.result);
    return report.success ? report.data : undefined;
  }

  async start(request: RunRequest): Promise<RunReport> {
    const dir = this.folderOf(request.run);
    mkdirSync(dir, { recursive: true });
    writeRequest(join(dir, REQUEST_FILE), request);
    await startJob(dir, this.runner(dir));
    const end = await waitForJob(dir, this.pollMs);
    if (end.state !== "ended") throw new Error(`The run ended without a report. Its folder is ${dir}.`);
    return RunReportSchema.parse(end.result);
  }
}
