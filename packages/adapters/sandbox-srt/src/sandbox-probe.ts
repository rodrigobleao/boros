import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { type Isolation, saidBy } from "@boros/application";
import { type ExecResult, type ExecSpec, runCommand } from "@boros/jobs";
import { sandboxFor } from "./sandbox.ts";

const HOME_MADE_FOR_THE_PROBE = "probed-home";
const TRACKED_FILE = "tracked.txt";
const COMMIT_AUTHOR = ["-c", "user.name=boros", "-c", "user.email=boros@localhost"];
const COMMAND_TIME_LIMIT_MS = 30_000;

const COMMAND_OF_EACH_JOB = {
  node: { program: process.execPath, args: ["-e", "0"] },
  git: { program: "git", args: ["ls-files"] },
};

type GateLayout = {
  readonly home: string;
  readonly workspace: string;
  readonly folderOfJobs: string;
  readonly repository: string;
  readonly environment: Record<string, string>;
};

export type JobRunner = (dir: string, command: ExecSpec) => Promise<ExecResult | undefined>;

export type GateTrial =
  | { readonly kind: "ran"; readonly endings: readonly (ExecResult | undefined)[] }
  | { readonly kind: "could-not-run"; readonly why: string };

const runProgram = promisify(execFile);

async function layOutGateAnew(scratch: string): Promise<GateLayout> {
  const home = resolve(scratch, HOME_MADE_FOR_THE_PROBE);
  const workspace = join(home, "workspace");
  const repository = join(home, "repository.git");
  const environment = { PATH: process.env["PATH"] ?? "", HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" };
  const outputOfGit = async (cwd: string, ...args: string[]): Promise<string> => {
    const { stdout } = await runProgram("git", args, { cwd, env: environment });
    return stdout.trim();
  };
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  await outputOfGit(home, "init", "--bare", repository);
  const emptyTree = await outputOfGit(repository, "hash-object", "-t", "tree", "/dev/null");
  const commit = await outputOfGit(repository, ...COMMIT_AUTHOR, "commit-tree", "-m", "probe", emptyTree);
  await outputOfGit(repository, "worktree", "add", workspace, commit);
  writeFileSync(join(workspace, TRACKED_FILE), "");
  await outputOfGit(workspace, "add", TRACKED_FILE);
  return { home, workspace, folderOfJobs: join(home, "jobs"), repository, environment };
}

async function endingsOfGateCommands(
  scratch: string,
  isolation: Isolation,
  runJob: JobRunner,
): Promise<(ExecResult | undefined)[]> {
  const { home, workspace, folderOfJobs, repository, environment } = await layOutGateAnew(scratch);
  const hold = sandboxFor(isolation, home)({ repository });
  const endings: (ExecResult | undefined)[] = [];
  for (const [job, command] of Object.entries(COMMAND_OF_EACH_JOB)) {
    const dir = join(folderOfJobs, job);
    const spec = { ...command, cwd: workspace, env: environment, timeoutMs: COMMAND_TIME_LIMIT_MS };
    endings.push(await runJob(dir, hold(spec, dir)));
  }
  return endings;
}

export async function tryGateInSandbox(
  scratch: string,
  isolation: Isolation,
  runJob: JobRunner,
): Promise<GateTrial> {
  try {
    return { kind: "ran", endings: await endingsOfGateCommands(scratch, isolation, runJob) };
  } catch (error) {
    return { kind: "could-not-run", why: saidBy(error) };
  }
}

export async function canSandboxHoldGate(
  scratch: string,
  isolation: Isolation,
  runJob: JobRunner,
): Promise<boolean> {
  const trial = await tryGateInSandbox(scratch, isolation, runJob);
  return trial.kind === "ran" && trial.endings.every((ending) => ending?.exitCode === 0);
}

export async function sandboxWorks(scratch: string, isolation: Isolation): Promise<boolean> {
  return canSandboxHoldGate(scratch, isolation, runCommand);
}
