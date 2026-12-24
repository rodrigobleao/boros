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
import {
  foldersIn,
  isUnderWay,
  type JobCommand,
  removeByWayOf,
  startJob,
  stopJob,
  waitForJob,
} from "@boros/jobs";
import { EffectIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { REQUEST_FILE } from "./constants.ts";
import { writeRequest } from "./run-folder.ts";

/**
 * The report in the result that a run left in its folder. A result in another form, such as one
 * that an older boros wrote, is a failure and never the same as no report: a run with no report is
 * started again, and this one was already carried out and paid.
 */
function reportIn(result: unknown, dir: string): RunReport {
  const report = RunReportSchema.safeParse(result);
  if (report.success) return report.data;
  throw new Error(
    `The report of the run cannot be read, and the run is not started again. Its folder is ${dir}.`,
  );
}

/** How one run is named among the troubles: the same way each time it is found, so it is said once. */
function nameOf(run: EffectRef): string {
  return `the run ${run.id} of the stream ${run.stream}`;
}

/** What is told of a run whose process is gone and left no report: it is paid again, and nothing else records it. */
function lostIn(run: EffectRef, dir: string): string {
  return `The run ${run.id} of the stream ${run.stream} was lost without a report, and is started again. Its folder is ${dir}.`;
}

/**
 * What stands behind `AgentRuntime`: each run gets a process of its own, where the runtime of a
 * vendor carries it out. The process goes on if boros dies, and leaves its report in the folder of
 * the run. So a run that boros asks for again is found: one that ended answers at once, one still
 * under way is waited for, and nothing is paid twice. A report that cannot be read fails whoever
 * asks for it, for the same reason. Only a run whose process is gone without a report is started
 * again, and that is told as a trouble.
 */
export class ProcessRuntime implements AgentRuntime {
  private readonly runsDir: string;
  private readonly runner: (dir: string) => JobCommand;
  private readonly pollMs: number | undefined;
  private readonly troubles: Troubles | undefined;

  /**
   * `runsDir` holds a folder per stream, and in it one per run. `runner` says how to start the
   * process that carries out the run whose folder it is given. `troubles` is where a run that was
   * lost is told, when there is such a place.
   */
  constructor(runsDir: string, runner: (dir: string) => JobCommand, pollMs?: number, troubles?: Troubles) {
    this.runsDir = resolve(runsDir);
    this.runner = runner;
    this.pollMs = pollMs;
    this.troubles = troubles;
  }

  /** Where a run keeps what was asked, what it printed and its report. */
  folderOf(run: EffectRef): string {
    return join(this.runsDir, run.stream, run.id);
  }

  /** The folder that holds every run of a stream, and nothing of another. */
  folderOfStream(stream: StreamId): string {
    return join(this.runsDir, StreamIdSchema.parse(stream));
  }

  /**
   * Removes for good the folders of every run of a stream, by way of `aside`, a place outside the
   * folder of the runs: whoever looks for runs finds all of them or none. It may be asked again,
   * and finishes a removal that was cut short. No other stream is touched.
   */
  removeStream(stream: StreamId, aside: string): void {
    removeByWayOf(this.folderOfStream(stream), aside);
  }

  async resume(run: EffectRef): Promise<RunReport | undefined> {
    const end = await waitForJob(this.folderOf(run), this.pollMs);
    if (end.state === "ended") return reportIn(end.result, this.folderOf(run));
    if (end.state === "lost") this.troubles?.tell(nameOf(run), [lostIn(run, this.folderOf(run))]);
    return undefined;
  }

  /** Ends the run for good: one under way is ended with everything it started, and one that has not started never will. */
  async stop(run: EffectRef): Promise<void> {
    await stopJob(this.folderOf(run));
  }

  /** The runs that have a process under way, whoever started them. */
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
    const dir = this.folderOf(request.run);
    mkdirSync(dir, { recursive: true });
    writeRequest(join(dir, REQUEST_FILE), request);
    await startJob(dir, this.runner(dir));
    const end = await waitForJob(dir, this.pollMs);
    if (end.state !== "ended") throw new Error(`The run ended without a report. Its folder is ${dir}.`);
    return reportIn(end.result, dir);
  }
}
