import { type ChildProcess, type ExecFileException, execFile } from "node:child_process";
import { accessSync, constants, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { type ProjectConfig, saidBy } from "@boros/application";
import { isAbsence, MS_PER_MINUTE } from "@boros/kernel";

/** No git operation of boros on a local repository should take longer than this. */
const GIT_TIMEOUT_MS = 2 * MS_PER_MINUTE;
const MAX_OUTPUT_BYTES = 10_000_000;

/** The author of the commits that boros makes. */
const AUTHOR_NAME = "boros";
const AUTHOR_EMAIL = "boros@localhost";

/**
 * The folder, in the data of a workspace or of a repository, where every git that boros starts
 * there leaves a file for as long as it runs. A boros that dies leaves its gits running, and the
 * next one finds there which they are. boros makes the folder the first time it works in a place:
 * where there is none, as in a folder that is no repository of boros, nothing is left.
 */
export const AT_WORK = "boros-at-work";

/**
 * What stands, in the name of such a file, between the process of the git and the process that
 * started it. The name says both, and the file holds nothing: a name cannot be half written.
 */
export const STARTED_BY = ".";

/**
 * Settings given on every call, which no file can override. Git runs programs that a repository
 * names: hooks, and a watcher of the file system. An agent writes in a workspace, so nothing found
 * there may choose a program that boros then runs outside the sandbox of the agent.
 */
const NO_PROGRAMS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/**
 * More of them, given as variables that git reads like settings said on the call: no file overrides
 * them either. An agent can make a repository of its own inside a workspace, with a configuration
 * of its own, and a git that is started inside that one obeys it. So no git of boros goes into a
 * repository that lies inside another. None asks one what changed in it, which `status` and `diff`
 * do of every one that the index holds a link to. And none works in one because the configuration
 * of the repository of boros says so, as `reset` and `merge` then do.
 */
const NOT_INSIDE = {
  GIT_CONFIG_KEY_0: "diff.ignoreSubmodules",
  GIT_CONFIG_VALUE_0: "all",
  GIT_CONFIG_KEY_1: "submodule.recurse",
  // unobservable: encoding: git takes a value that was cut to nothing for a no as well
  GIT_CONFIG_VALUE_1: "false",
};

const SETTINGS_NO_FILE_OVERRIDES = {
  GIT_CONFIG_COUNT: "5",
  ...NOT_INSIDE,
  GIT_CONFIG_KEY_2: "protocol.allow",
  GIT_CONFIG_VALUE_2: "never",
  GIT_CONFIG_KEY_3: "diff.submodule",
  GIT_CONFIG_VALUE_3: "short",
  GIT_CONFIG_KEY_4: "diff.external",
  GIT_CONFIG_VALUE_4: "",
};

/** How the program is named in the folders of a `PATH`. */
const GIT = "git";

/** The git that every call runs, and the folders where that git looks for the programs it starts itself. */
export type Found = {
  readonly program: string;
  /** As a `PATH` names them. */
  readonly folders: string;
};

/** Whether a path is a program that this process may run: a file, and no folder that bears the name. */
function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Git as the folders of a `PATH` hold it, and those folders. Only a folder that is named whole,
 * from the root, counts. An empty entry, `.` and any folder named from where a program stands
 * mean a folder of the workspace when git is started there, and an agent writes there: a program
 * named `git` that it left would be run in place of git, outside every sandbox.
 *
 * The program is answered by its whole path, so nothing looks for it again when it is run. When no
 * folder holds it, it is answered by its name alone, and a call fails as for any missing program.
 */
export function gitIn(path: string): Found {
  const folders = path.split(delimiter).filter((folder) => isAbsolute(folder));
  const program = folders.map((folder) => join(folder, GIT)).find(isProgram) ?? GIT;
  return { program, folders: folders.join(delimiter) };
}

/** What `findGit` found last. Nothing before the first call to git of this process. */
let found: Found | undefined;

/**
 * Finds git in the `PATH` of this process, for every call from now on. It is done once, at the
 * first call: the folders that boros was started with do not change while it runs. A test that
 * puts a program in front of git says so by calling this again.
 */
export function findGit(path: string = process.env["PATH"] ?? ""): Found {
  found = gitIn(path);
  return found;
}

/**
 * Where the data of a checkout is, said by boros. Without it git believes the `.git` file of the
 * folder it runs in, and that file is in reach of whatever worked there.
 */
export type Bound = {
  readonly gitDir: string;
  readonly workTree: string;
};

/**
 * Git runs with no configuration of the machine or of the user: no signing, no aliases. The same
 * command gives the same result on every machine.
 */
function environment(
  folders: string,
  bound: Bound | undefined,
  more: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    PATH: folders,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    // A repository may say that a remote holds the objects it lacks, and git then fetches one by
    // itself with the program named for that remote. The repository of boros lacks none.
    GIT_NO_LAZY_FETCH: "1",
    ...SETTINGS_NO_FILE_OVERRIDES,
    GIT_AUTHOR_NAME: AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: AUTHOR_NAME,
    GIT_COMMITTER_EMAIL: AUTHOR_EMAIL,
    ...(bound ? { GIT_DIR: bound.gitDir, GIT_WORK_TREE: bound.workTree } : {}),
    ...more,
  };
}

/**
 * A branch by its whole name. Git takes a short name too, and then a tag of the same name is taken
 * for the branch: the whole name is the one that means one thing.
 */
export function branchRef(name: string): string {
  return `refs/heads/${name}`;
}

/** The trunk of a project by its whole name, so that no tag of the same name is taken for it. */
export function trunkOf(project: ProjectConfig): string {
  return branchRef(project.trunk);
}

export type GitResult = {
  readonly ok: boolean;
  readonly output: string;
  readonly status: number | string | null | undefined;
  readonly notOnRecord?: string;
  readonly isCutByLimit?: true;
};

export function isChildCutByTimeLimit(started: ChildProcess, failure: ExecFileException | null): boolean {
  // why: Node also kills a git that prints more than execFile holds, and says so only in the code of its error; held by "is told as one that failed, and not as cut, when it printed more than is held"
  if (typeof failure?.code === "string") return false;
  // why: when the limit passes before the exit of git was handled, Node tells no error and an empty text; held by "is cut when this process was busy past the limit, though git printed and ended with %s"
  return started.killed || failure?.killed === true || started.stdout?.readableEnded === false;
}

function writeRecordAtWork(record: string): Pick<GitResult, "notOnRecord"> {
  try {
    writeFileSync(record, "");
    return {};
  } catch (failure) {
    return isAbsence(failure) ? {} : { notOnRecord: saidBy(failure) };
  }
}

/**
 * Runs git and answers whether it succeeded. For questions whose answer is the exit status. `more`
 * are variables for this one call, such as an index other than the one of the checkout. `timeoutMs`
 * is how long the call may take, for the few that work with another machine. While it runs, it is
 * on record in the data of the checkout, or of the repository when it is bound to no checkout.
 */
export function git(
  cwd: string,
  args: readonly string[],
  bound?: Bound,
  more: Readonly<Record<string, string>> = {},
  timeoutMs: number = GIT_TIMEOUT_MS,
): Promise<GitResult> {
  const { program, folders } = found ?? findGit();
  const env = environment(folders, bound, more);
  const options = { cwd, env, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES };
  return new Promise((resolve) => {
    const child = execFile(program, [...NO_PROGRAMS, ...args], options, (error, stdout, stderr) => {
      // why: a removal from a folder that may not be entered throws, and the call would never answer; held by "answers why it is not on record when the folder of records may not be entered"
      if (written.notOnRecord === undefined) rmSync(record, { force: true });
      if (isChildCutByTimeLimit(child, error)) {
        const cut = `git was cut by its limit of ${timeoutMs} ms`;
        return resolve({ ok: false, output: cut, status: undefined, isCutByLimit: true, ...written });
      }
      const status = error?.code;
      const output = error ? `${stdout}${stderr}`.trim() : stdout.trim();
      resolve({ ok: !error, output, status, ...written });
    });
    const record = join(bound?.gitDir ?? cwd, AT_WORK, `${child.pid}${STARTED_BY}${process.pid}`);
    const written = writeRecordAtWork(record);
  });
}

function describeFailedGit(cwd: string, args: readonly string[], { output }: GitResult): string {
  return `git ${args.join(" ")} failed in ${cwd}: ${output}`;
}

export async function askGitAndRefuseCutAnswer(
  cwd: string,
  args: readonly string[],
  bound?: Bound,
): Promise<GitResult> {
  const result = await git(cwd, args, bound);
  if (result.isCutByLimit) throw new Error(describeFailedGit(cwd, args, result));
  return result;
}

export async function hasBranchNamed(repository: string, branch: string): Promise<boolean> {
  return (await askGitAndRefuseCutAnswer(repository, ["rev-parse", branchRef(branch)])).ok;
}

/** Runs git and answers what it printed. Throws when git fails, with what it said. */
export async function gitOutput(
  cwd: string,
  args: readonly string[],
  bound?: Bound,
  more: Readonly<Record<string, string>> = {},
): Promise<string> {
  const result = await git(cwd, args, bound, more);
  if (!result.ok) throw new Error(describeFailedGit(cwd, args, result));
  return result.output;
}

// why: a protocol that the file of a repository allows by its name beats the setting given on every call, and no file beats this variable; held by "is reached by the protocol of its own address, and by no other that the repository puts in its place and allows"
export function allowProtocolAlone(protocol: string): Record<string, string> {
  return { GIT_ALLOW_PROTOCOL: protocol };
}

export function gitOutputWithFilesAllowed(cwd: string, args: readonly string[]): Promise<string> {
  return gitOutput(cwd, args, undefined, allowProtocolAlone("file"));
}

/**
 * Git in a checkout, told by boros where the data of the checkout is, and what it answered. The
 * folder is where an agent writes, so git is never left to believe what it finds there.
 */
export function inside(checkout: Bound, args: readonly string[]): Promise<GitResult> {
  return git(checkout.workTree, args, checkout);
}

/** The same, for what git printed. Throws when git fails, with what it said. */
export function outputInside(checkout: Bound, args: readonly string[]): Promise<string> {
  return gitOutput(checkout.workTree, args, checkout);
}
