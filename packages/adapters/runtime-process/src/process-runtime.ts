import { mkdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  type AgentRuntime,
  describeLossInFolder,
  type EffectRef,
  type LeftByWork,
  type LostStartOfWork,
  type RunReport,
  RunReportSchema,
  type RunRequest,
  type SubjectOfTrouble,
  subjectThatEnded,
  type Troubles,
  takeLostStartFromJob,
} from "@boros/application";
import {
  endJobForNow,
  endProcessesLeftByEndedJobs,
  findLastStartIfLost,
  foldersAtDepth,
  foldersIn,
  foldersOfJobsUnderWay,
  isEndOfOutputCut,
  type JobCommand,
  type JobEnd,
  type LeftByEndedJob,
  type LostStart,
  lostStartsOfFolder,
  processesEndedAfterJobs,
  stopJob,
  waitForJob,
} from "@boros/jobs";
import type { StreamId } from "@boros/kernel";
import { REQUEST_FILE } from "./constants.ts";
import { findSessionKeptInFolder, forgetSessionKeptInFolder } from "./kept-session.ts";
import { runsNamedByFolder, writeRequestAllAtOnce } from "./run-folder.ts";
import {
  type FolderOfRun,
  removeTemporaryFolderOfEndedRun,
  removeTemporaryFoldersOfEndedRuns,
  startRunInOwnTemporaryFolder,
} from "./temporary-folder-of-run.ts";

const RUN_DEPTH = 2;
const RUN_DEPTH_IN_FOLDER_OF_STREAM = 1;
const THE_FOLDER_ITSELF = 0;

function reportLeftByEndedRun(result: unknown, dir: string): RunReport {
  const report = RunReportSchema.safeParse(result);
  if (report.success) return report.data;
  // why: a run whose result is in another form was already carried out and paid, so it fails and is never started again; held by "fails whoever looks for it, naming its folder, and is not carried out again"
  throw new Error(
    `The report of the run cannot be read, and the run is not started again. Its folder is ${dir}.`,
  );
}

function readLostStart(lost: LostStart): LostStartOfWork {
  return takeLostStartFromJob(lost, isEndOfOutputCut(lost));
}

async function findLossOfRun(dir: string): Promise<LostStartOfWork | undefined> {
  const lost = await findLastStartIfLost(dir);
  return lost && readLostStart(lost);
}

function subjectOfLostRun(run: EffectRef): SubjectOfTrouble {
  return subjectThatEnded(`the run ${run.id} of the stream ${run.stream}`);
}

function nameLossOfRun({ id, stream }: EffectRef): string {
  return `The run ${id} of the stream ${stream} was lost without a report, and is started again`;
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

  private describeFolder(run: EffectRef): FolderOfRun {
    return { run, dir: this.folderOfRun(run), troubles: this.troubles };
  }

  private async waitUntilRunLeftNothing(run: EffectRef): Promise<JobEnd> {
    try {
      return await waitForJob(this.folderOfRun(run), this.pollMs);
    } finally {
      await removeTemporaryFolderOfEndedRun(this.describeFolder(run));
    }
  }

  async resume(run: EffectRef): Promise<RunReport | undefined> {
    const end = await this.waitUntilRunLeftNothing(run);
    if (end.state === "ended") return reportLeftByEndedRun(end.result, this.folderOfRun(run));
    if (end.state === "lost") {
      const dir = this.folderOfRun(run);
      const words = describeLossInFolder(nameLossOfRun(run), dir, await findLossOfRun(dir));
      this.troubles?.tell(subjectOfLostRun(run), [words.withWhatItPrinted]);
    }
    return undefined;
  }

  async listLostStarts(run: EffectRef): Promise<LostStartOfWork[]> {
    return (await lostStartsOfFolder(this.folderOfRun(run))).map(readLostStart);
  }

  async findKeptSession(run: EffectRef): Promise<string | undefined> {
    return findSessionKeptInFolder(this.folderOfRun(run));
  }

  async stop(run: EffectRef): Promise<void> {
    await stopJob(this.folderOfRun(run));
    await removeTemporaryFolderOfEndedRun(this.describeFolder(run));
  }

  async endForNow(run: EffectRef): Promise<void> {
    await endJobForNow(this.folderOfRun(run));
    await removeTemporaryFolderOfEndedRun(this.describeFolder(run));
  }

  private async listRunsUnderWayUnder(folder: string, depth: number): Promise<EffectRef[]> {
    const folders = await foldersOfJobsUnderWay(folder, depth);
    return folders.flatMap((each) => runsNamedByFolder(this.runsDir, each));
  }

  async underWay(): Promise<EffectRef[]> {
    return this.listRunsUnderWayUnder(this.runsDir, RUN_DEPTH);
  }

  async listRunsUnderWayOfStream(stream: StreamId): Promise<EffectRef[]> {
    return this.listRunsUnderWayUnder(join(this.runsDir, stream), RUN_DEPTH_IN_FOLDER_OF_STREAM);
  }

  private tellWhatRunLeft(left: LeftByEndedJob): LeftByWork[] {
    const { folder } = left;
    if (left.kind === "failed")
      return [{ kind: "failed", why: `What ended runs left in ${folder} may still be running: ${left.why}` }];
    const start = `${relative(this.runsDir, folder)}:${left.start}`;
    const fact =
      left.kind === "ended"
        ? { kind: left.kind, count: left.count }
        : { kind: left.kind, lost: readLostStart(left.lost) };
    return runsNamedByFolder(this.runsDir, folder).map((ref) => ({
      ...fact,
      work: { kind: "run", ref },
      start,
    }));
  }

  private listFoldersNotToldAsFailed(left: readonly LeftByEndedJob[]): string[] {
    const failed = new Set(left.flatMap(({ kind, folder }) => (kind === "failed" ? [folder] : [])));
    const foldersInside = (folder: string) => (failed.has(folder) ? [] : foldersIn(folder));
    return foldersAtDepth(this.runsDir, RUN_DEPTH, foldersInside).filter((folder) => !failed.has(folder));
  }

  async endProcessesLeftByEndedRuns(): Promise<LeftByWork[]> {
    const left = await endProcessesLeftByEndedJobs(this.runsDir, RUN_DEPTH);
    const folders = this.listFoldersNotToldAsFailed(left);
    await removeTemporaryFoldersOfEndedRuns(this.runsDir, folders, this.troubles);
    return left.flatMap((each) => this.tellWhatRunLeft(each));
  }

  async processesEndedAfterRun(run: EffectRef): Promise<LeftByWork[]> {
    const left = await processesEndedAfterJobs(this.folderOfRun(run), THE_FOLDER_ITSELF);
    return left.flatMap((each) => this.tellWhatRunLeft(each));
  }

  async start(request: RunRequest): Promise<RunReport> {
    const dir = this.folderOfRun(request.run);
    mkdirSync(dir, { recursive: true });
    // why: a session that kills its run would come back after the clean start that left it out; held by "forgets the session it keeps when it is started with none, also when that start dies before it says one"
    if (request.session === undefined) forgetSessionKeptInFolder(dir);
    writeRequestAllAtOnce(join(dir, REQUEST_FILE), request);
    await startRunInOwnTemporaryFolder(this.describeFolder(request.run), this.runner(dir));
    const end = await this.waitUntilRunLeftNothing(request.run);
    if (end.state !== "ended")
      throw new Error(
        describeLossInFolder("The run ended without a report", dir, await findLossOfRun(dir)).howItEnded,
      );
    this.troubles?.tell(subjectOfLostRun(request.run), []);
    return reportLeftByEndedRun(end.result, dir);
  }
}
