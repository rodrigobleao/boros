import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { foldersIn } from "@boros/jobs";

const HOME_MADE_FOR_THE_PROBE = "probed-home";
const FOLDER_OF_JOBS_IN_THE_HOME = "jobs";
const FILE_THAT_NOTHING_OPENS = "unopened.txt";
const FILE_TRIED_OUTSIDE_THE_WORKSPACE = "written-outside.txt";
const FILE_TRIED_IN_THE_REPOSITORY = "written-by-the-probe.txt";
const COMMIT_AUTHOR = ["-c", "user.name=boros", "-c", "user.email=boros@localhost"];

export const TRACKED_FILE = "tracked.txt";

export type GateLayout = {
  readonly home: string;
  readonly workspace: string;
  readonly folderOfJobs: string;
  readonly repository: string;
  readonly unopenedFile: string;
  readonly fileOutsideWorkspace: string;
  readonly fileInRepository: string;
  readonly environment: Record<string, string>;
};

const runProgram = promisify(execFile);

export function foldersOfJobsOfProbe(scratch: string): string[] {
  const folderOfJobs = join(scratch, HOME_MADE_FOR_THE_PROBE, FOLDER_OF_JOBS_IN_THE_HOME);
  return foldersIn(folderOfJobs).map((job) => join(folderOfJobs, job));
}

export async function layOutGateAnew(scratch: string, wordOfUnopenedFile: string): Promise<GateLayout> {
  const home = resolve(scratch, HOME_MADE_FOR_THE_PROBE);
  const workspace = join(home, "workspace");
  const repository = join(home, "repository.git");
  const unopenedFile = join(home, FILE_THAT_NOTHING_OPENS);
  const environment = { PATH: process.env["PATH"] ?? "", HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" };
  const outputOfGit = async (cwd: string, ...args: string[]): Promise<string> => {
    const { stdout } = await runProgram("git", args, { cwd, env: environment });
    return stdout.trim();
  };
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(unopenedFile, wordOfUnopenedFile);
  await outputOfGit(home, "init", "--bare", repository);
  const emptyTree = await outputOfGit(repository, "hash-object", "-t", "tree", "/dev/null");
  const commit = await outputOfGit(repository, ...COMMIT_AUTHOR, "commit-tree", "-m", "probe", emptyTree);
  await outputOfGit(repository, "worktree", "add", workspace, commit);
  writeFileSync(join(workspace, TRACKED_FILE), "");
  await outputOfGit(workspace, "add", TRACKED_FILE);
  return {
    home,
    workspace,
    folderOfJobs: join(home, FOLDER_OF_JOBS_IN_THE_HOME),
    repository,
    unopenedFile,
    fileOutsideWorkspace: join(home, FILE_TRIED_OUTSIDE_THE_WORKSPACE),
    fileInRepository: join(repository, FILE_TRIED_IN_THE_REPOSITORY),
    environment,
  };
}
