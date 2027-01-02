import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EffectRef,
  type GateRequest,
  GateSpecSchema,
  type RunRequest,
  type Work,
} from "@boros/application";
import {
  EXIT_CODE_OF_LOST_START,
  type ProcessLeftRunning,
  runRequest,
  TEXT_WITH_KEY,
  type WayToLoseStart,
} from "@boros/application/testing";
import type { GateOptions } from "@boros/gates-command";
import { type ExecSpec, inspectJob, nodeJob, startJob, startOf, temporaryFolderOfJob } from "@boros/jobs";
import {
  makeEndingsUnreadable,
  pidWrittenIn,
  startSleeperOfNoJob,
  startStubbornNodeScript,
  waitUntilGone,
} from "@boros/jobs/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { adaptersOverFolder } from "./adapters-over-folder.ts";
import { EXIT_CODE_OF_RUN_VARIABLE, OWN_PID_FILE_VARIABLE, WORDS_OF_RUN_VARIABLE } from "./loss-variables.ts";
import { PID_FILE_VARIABLE } from "./pid-file-variable.ts";

const BOROS_THAT_STARTS_WORK = fileURLToPath(new URL("./boros-that-starts-work.ts", import.meta.url));
const LEAVING_JOB = fileURLToPath(new URL("./leaving-job.ts", import.meta.url));

const LASTING_MS = 10 * MS_PER_MINUTE;
const LEAVING_GATE = "leaving";

const FOLDERS_OF_NO_STREAM = ["runs/not a stream/run-1", "evidence/not a stream/round-1/1-tests"];

const RUN_THE_ARGUMENTS = `
  const [program, ...args] = process.argv.slice(1);
  process.exit(require("node:child_process").spawnSync(program, args, { stdio: "inherit" }).status);
`;

const gateOfScript = (name: string, script: string) =>
  GateSpecSchema.parse({ name, command: [process.execPath, "-e", script], timeoutMs: LASTING_MS });

function leaveStubbornThenRun(spec: ExecSpec, folder: string): ExecSpec {
  const script = startStubbornNodeScript(join(folder, "left.pid")) + RUN_THE_ARGUMENTS;
  return { ...spec, program: process.execPath, args: ["-e", script, spec.program, ...spec.args] };
}

const printKeyThenLast = (pidFile: string) => `
  const fs = require("node:fs");
  fs.writeSync(1, ${JSON.stringify(TEXT_WITH_KEY)});
  fs.writeFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");
  setTimeout(() => {}, ${LASTING_MS});
`;

const makeCommandUnreadableToItsJob = (spec: ExecSpec): ExecSpec => ({ ...spec, timeoutMs: Number.NaN });

type AskedWork =
  | { readonly kind: "run"; readonly request: RunRequest }
  | { readonly kind: "gates"; readonly request: GateRequest };

async function killLeaderOfJob(folder: string): Promise<void> {
  const status = await inspectJob(folder);
  if (status.state !== "running") throw new Error(`The job in ${folder} is ${status.state}.`);
  process.kill(status.pid, "SIGKILL");
  await waitUntilGone(status.pid);
}

async function failUnlessLost(work: Promise<unknown>): Promise<void> {
  const why = await work.then(
    () => "It left its answer.",
    (failure: unknown) => String(failure),
  );
  if (!/ended without (?:a report|saying how)/.test(why)) throw new Error(`The work was not lost: ${why}`);
}

async function failOnceItEnds(boros: ChildProcess): Promise<never> {
  const [code] = await once(boros, "exit");
  throw new Error(`The boros that starts the work ended by itself, with the exit code ${code}.`);
}

export class WorkLeftRunning {
  private readonly folder: string;
  private readonly followed: { readonly pid: number; readonly startedAt: string }[] = [];

  constructor(folder: string) {
    this.folder = folder;
    mkdirSync(join(folder, "workspace"), { recursive: true });
  }

  private workspaceOf({ stream }: EffectRef): GateRequest["workspace"] {
    return { stream, path: join(this.folder, "workspace") };
  }

  private roundOf(ref: EffectRef, scripts: Readonly<Record<string, string>>): GateRequest {
    const gates = Object.entries(scripts).map(([name, script]) => gateOfScript(name, script));
    return { ref, workspace: this.workspaceOf(ref), repository: "/nowhere.git", gates, environment: {} };
  }

  private runWithEnvironment(ref: EffectRef, environment: Readonly<Record<string, string>>): AskedWork {
    const workspace = this.workspaceOf(ref);
    const request = runRequest({ path: workspace.path, run: ref, workspace, environment });
    return { kind: "run", request };
  }

  private requestThatPrintsKey({ kind, ref }: Work, pidFile: string): AskedWork {
    if (kind === "gates")
      return { kind, request: this.roundOf(ref, { [LEAVING_GATE]: printKeyThenLast(pidFile) }) };
    return this.runWithEnvironment(ref, {
      [WORDS_OF_RUN_VARIABLE]: TEXT_WITH_KEY,
      [OWN_PID_FILE_VARIABLE]: pidFile,
    });
  }

  private requestThatLeaves({ kind, ref }: Work, pidFile: string): AskedWork {
    if (kind === "gates") {
      const script = `${startStubbornNodeScript(pidFile)} setTimeout(() => {}, ${LASTING_MS})`;
      return { kind, request: this.roundOf(ref, { [LEAVING_GATE]: script }) };
    }
    return this.runWithEnvironment(ref, { [PID_FILE_VARIABLE]: pidFile });
  }

  private folderOfJob({ kind, ref }: Work): string {
    const { runtime, gates } = adaptersOverFolder(this.folder);
    return kind === "run" ? runtime.folderOfRun(ref) : join(gates.folderOf(ref), `1-${LEAVING_GATE}`);
  }

  private async followProcess(pid: number): Promise<ProcessLeftRunning> {
    const startedAt = await startOf(pid);
    if (startedAt === undefined) throw new Error(`The process ${pid} ended by itself.`);
    this.followed.push({ pid, startedAt });
    return {
      isRunning: async () => (await startOf(pid)) === startedAt,
      untilGone: () => waitUntilGone(pid),
    };
  }

  private makeRoomForPidOf({ kind, ref }: Work): string {
    const pidFile = join(this.folder, `${kind}-${ref.stream}-${ref.id}.pid`);
    rmSync(pidFile, { force: true });
    return pidFile;
  }

  private async startInBorosThatDies<Seen>(
    asked: AskedWork,
    waitUntilAtWork: () => Promise<Seen>,
  ): Promise<Seen> {
    const { program, args } = nodeJob(BOROS_THAT_STARTS_WORK, [this.folder, JSON.stringify(asked)]);
    const boros = spawn(program, args, { stdio: ["ignore", "ignore", "inherit"] });
    const ended = failOnceItEnds(boros);
    try {
      return await Promise.race([waitUntilAtWork(), ended]);
    } finally {
      boros.kill("SIGKILL");
      await ended.catch(() => undefined);
    }
  }

  async startThatLeavesProcess(work: Work): Promise<ProcessLeftRunning> {
    const pidFile = this.makeRoomForPidOf(work);
    return this.startInBorosThatDies(this.requestThatLeaves(work, pidFile), async () =>
      this.followProcess(await pidWrittenIn(pidFile)),
    );
  }

  private startInThisBoros(asked: AskedWork, options: GateOptions = {}): Promise<unknown> {
    const { runtime, gates } = adaptersOverFolder(this.folder, options);
    return asked.kind === "run" ? runtime.start(asked.request) : gates.runRound(asked.request);
  }

  private async loseStartByExitCode({ kind, ref }: Work): Promise<void> {
    const exitCode = String(EXIT_CODE_OF_LOST_START);
    const lost =
      kind === "run"
        ? this.startInThisBoros(this.runWithEnvironment(ref, { [EXIT_CODE_OF_RUN_VARIABLE]: exitCode }))
        : this.startInThisBoros(
            { kind, request: this.roundOf(ref, { [LEAVING_GATE]: "0" }) },
            { wrap: () => makeCommandUnreadableToItsJob },
          );
    await failUnlessLost(lost);
  }

  async loseStartThatPrintsKey(work: Work, way: WayToLoseStart): Promise<void> {
    if (way === "exits_with_code") return this.loseStartByExitCode(work);
    const pidFile = this.makeRoomForPidOf(work);
    const asked = this.requestThatPrintsKey(work, pidFile);
    if (way === "ends_with_no_boros") {
      await this.startInBorosThatDies(asked, () => pidWrittenIn(pidFile));
      return killLeaderOfJob(this.folderOfJob(work));
    }
    const lost = failUnlessLost(this.startInThisBoros(asked));
    await Promise.race([pidWrittenIn(pidFile), lost]);
    await killLeaderOfJob(this.folderOfJob(work));
    await lost;
  }

  async killWithNobodyWaiting(work: Work): Promise<void> {
    await killLeaderOfJob(this.folderOfJob(work));
  }

  async startProcessOfNoJob(): Promise<ProcessLeftRunning> {
    return this.followProcess(startSleeperOfNoJob());
  }

  async makeImpossibleToEnd(work: Work): Promise<void> {
    makeEndingsUnreadable(this.folderOfJob(work));
  }

  async leaveFromTwoGatesAndProbe({ ref }: Work): Promise<void> {
    const { gates } = adaptersOverFolder(this.folder, { wrap: () => leaveStubbornThenRun });
    const round = this.roundOf(ref, { passing: "process.exit(0)", refusing: "process.exit(1)" });
    await gates.runRound(round);
    await gates.evidenceOfFailedGate(round);
  }

  async askRoundForOtherGates({ ref }: Work): Promise<void> {
    const { gates } = adaptersOverFolder(this.folder);
    await gates.runRound(this.roundOf(ref, { passing: "0", refusing: "0" }));
  }

  async leaveUnderNamesOfNoStream(): Promise<ProcessLeftRunning[]> {
    const left: ProcessLeftRunning[] = [];
    for (const [index, name] of FOLDERS_OF_NO_STREAM.entries()) {
      const folder = join(this.folder, name);
      const pidFile = join(this.folder, `of-no-stream-${index}.pid`);
      await startJob(folder, nodeJob(LEAVING_JOB, [pidFile, folder]));
      left.push(await this.followProcess(await pidWrittenIn(pidFile)));
      await killLeaderOfJob(folder);
    }
    return left;
  }

  hasTemporaryFolder(run: Work): boolean {
    return existsSync(temporaryFolderOfJob(this.folderOfJob(run)));
  }

  async endWhatIsStillRunning(): Promise<void> {
    for (const { pid, startedAt } of this.followed.splice(0)) {
      if ((await startOf(pid)) !== startedAt) continue;
      process.kill(pid, "SIGKILL");
      await waitUntilGone(pid);
    }
  }
}
