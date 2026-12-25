import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type AgentRuntime,
  type EffectRef,
  type RunReport,
  RunReportSchema,
  type RunRequest,
  type Troubles,
} from "@boros/application";
import { foldersIn, isUnderWay, type JobCommand, startJob, stopJob, waitForJob } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { REQUEST_FILE } from "./constants.ts";
import { writeRequestAllAtOnce } from "./run-folder.ts";

function reportLeftByEndedRun(result: unknown, dir: string): RunReport {
  const report = RunReportSchema.safeParse(result);
  if (report.success) return report.data;
  // why: a run whose result is in another form was already carried out and paid, so it fails and is never started again; held by "fails whoever looks for it, naming its folder, and is not carried out again"
  throw new Error(
    `The report of the run cannot be read, and the run is not started again. Its folder is ${dir}.`,
  );
}

function runNamedInTroubles(run: EffectRef): string {
  return `the run ${run.id} of the stream ${run.stream}`;
}

function describeRunLostWithoutReport(run: EffectRef, dir: string): string {
  return `The run ${run.id} of the stream ${run.stream} was lost without a report, and is started again. Its folder is ${dir}.`;
}

export class ProcessRuntime implements AgentRuntime {
  private readonly runsDir: string;
  private readonly runner: (dir: string) => JobCommand;
  private readonly pollMs: number | undefined;
  private readonly troubles: Troubles | undefined;

  constructor(runsDir: string, runner: (dir: string) => JobCommand, pollMs?: number, troubles?: Troubles) {
    this.runsDir = resolve(runsDir);
    this.runner = runner;
    this.pollMs = pollMs;
    this.troubles = troubles;
  }

  folderOfRun(run: EffectRef): string {
    return join(this.runsDir, run.stream, run.id);
  }

  async resume(run: EffectRef): Promise<RunReport | undefined> {
    const end = await waitForJob(this.folderOfRun(run), this.pollMs);
    if (end.state === "ended") return this.reportThatEndsLostRun(run, end.result);
    if (end.state === "lost")
      this.troubles?.tell(runNamedInTroubles(run), [
        describeRunLostWithoutReport(run, this.folderOfRun(run)),
      ]);
    return undefined;
  }

  async stop(run: EffectRef): Promise<void> {
    await stopJob(this.folderOfRun(run));
  }

  async underWay(): Promise<EffectRef[]> {
    const found: EffectRef[] = [];
    for (const streamName of foldersIn(this.runsDir)) {
      for (const runName of foldersIn(join(this.runsDir, streamName))) {
        const stream = StreamIdSchema.safeParse(streamName);
        const id = EffectIdSchema.safeParse(runName);
        if (!stream.success || !id.success) continue;
        if (await isUnderWay(join(this.runsDir, streamName, runName)))
          found.push({ stream: stream.data, id: id.data });
      }
    }
    return found;
  }

  async start(request: RunRequest): Promise<RunReport> {
    const dir = this.folderOfRun(request.run);
    mkdirSync(dir, { recursive: true });
    writeRequestAllAtOnce(join(dir, REQUEST_FILE), request);
    await startJob(dir, this.runner(dir));
    const end = await waitForJob(dir, this.pollMs);
    if (end.state !== "ended") throw new Error(`The run ended without a report. Its folder is ${dir}.`);
    return this.reportThatEndsLostRun(request.run, end.result);
  }

  private reportThatEndsLostRun(run: EffectRef, result: unknown): RunReport {
    const report = reportLeftByEndedRun(result, this.folderOfRun(run));
    this.troubles?.tell(runNamedInTroubles(run), []);
    return report;
  }
}
