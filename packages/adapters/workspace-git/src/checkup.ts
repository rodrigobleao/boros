import { existsSync } from "node:fs";
import type { Examinable, Finding, Installed, ProjectConfig } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { allowProtocolAlone, branchRef, type GitResult, git } from "./shared/git.ts";
import { credentialSettings, protocolOfAddress, type Remote, reachOf, remoteOf } from "./trunk/remote.ts";

/**
 * The oldest git that boros works with. A stream that the trunk left behind is put on top of it
 * with `merge-tree`, which writes the tree of a merge since this version. Everything else that
 * boros asks of git is older.
 */
const LEAST_GIT = [2, 38, 0] as const;

/** A version as git says it, among the other words of its answer. */
const VERSION = /(\d+)\.(\d+)(?:\.(\d+))?/;

/** A remote that works answers a reading in seconds. A look does not wait as long as the work does. */
const REMOTE_LOOK_TIMEOUT_MS = 20 * MS_PER_SECOND;

/**
 * Where git is started for a look: the root of the system, where boros keeps no record of the gits
 * at work. Started in a repository, git would leave such a record there for a moment, and a look
 * changes nothing. The repository is named to git in its arguments.
 */
const NOWHERE = "/";

/** How a look runs git: the arguments, and for a call that reaches a remote, what it needs of the machine. */
export type GitLook = (
  args: readonly string[],
  reach?: Readonly<Record<string, string>>,
) => Promise<GitResult>;

const look: GitLook = (args, reach) => {
  // unobservable: duration: a test would wait twenty seconds to see the shorter time
  const [more, timeoutMs] = reach === undefined ? [] : [reach, REMOTE_LOOK_TIMEOUT_MS];
  // unobservable: fence: the record that git leaves where it is started is gone when git ends, so no test sees where that was
  return git(NOWHERE, args, undefined, more, timeoutMs);
};

const shown = (version: readonly number[]) => version.join(".");

/** Whether a version is at least another, part by part from the first. */
function atLeast(version: readonly number[], least: readonly number[]): boolean {
  for (const [index, wanted] of least.entries()) {
    const part = version[index] ?? 0;
    if (part > wanted) return true;
    if (part < wanted) return false;
  }
  return true;
}

/** Whether git is on this machine, and new enough for what boros asks of it. */
async function gitItself(run: GitLook): Promise<Finding> {
  const asked = await run(["--version"]);
  const read = VERSION.exec(asked.ok ? asked.output : "");
  const needs = `boros needs ${shown(LEAST_GIT)} or newer`;
  if (!read) {
    return {
      name: "git",
      status: "wrong",
      seen: `git did not answer when asked for its version, and ${needs}.`,
      said: asked.output,
      advice: `Install git ${shown(LEAST_GIT)} or newer, in a folder that is on the PATH boros is started with.`,
    };
  }
  const version = read.slice(1).map((part) => Number(part ?? 0));
  if (atLeast(version, LEAST_GIT))
    return { name: "git", status: "ok", seen: `git ${shown(version)} is here; ${needs}.` };
  return {
    name: "git",
    status: "wrong",
    seen: `git ${shown(version)} is here, and ${needs}: an older one cannot put a stream on top of the trunk again.`,
    advice: `Install git ${shown(LEAST_GIT)} or newer, in a folder that comes first on the PATH boros is started with.`,
  };
}

/** Git asked about the repository of a project, which it is told by name and never started in. */
function inRepository(run: GitLook, project: ProjectConfig, args: readonly string[]): Promise<GitResult> {
  return run(["--git-dir", project.repository, ...args]);
}

/** The commit that the trunk of a project is at in its repository, or nothing when it has none there. */
async function trunkOf(run: GitLook, project: ProjectConfig): Promise<string | undefined> {
  const asked = ["rev-parse", "--verify", "--quiet", `${branchRef(project.trunk)}^{commit}`];
  const found = await inRepository(run, project, asked);
  return found.ok ? found.output : undefined;
}

/** How a project gets a repository, said to whoever has none or an empty one. */
function howToMake(project: ProjectConfig): string {
  return project.remote === undefined
    ? `A project that names no remote needs a bare repository that already holds its trunk ${project.trunk}: make one with \`git clone --bare\` from where the project is kept, at the path that \`repository\` names in the project file.`
    : "Run `boros init` with this project file: it makes the empty repository, and the trunk comes from the remote when the first stream starts.";
}

/**
 * The settings by which a repository names a program for git to run on files: one that changes a
 * file on its way in or out, one that compares two versions of a file, one that merges them. Which
 * files go through such a program is said by a `.gitattributes`, and an agent writes that file in
 * its workspace.
 */
const PROGRAMS_ON_FILES =
  "^(filter\\..+\\.(clean|smudge|process)|diff\\..+\\.(textconv|command)|diff\\.external|merge\\..+\\.driver)$";

const SCOPE_END = "\t";
const GIVEN_ON_THE_CALL = `command${SCOPE_END}`;

function settingsNamedByFiles(listedWithScopes: string): string {
  const ofFiles = listedWithScopes.split("\n").filter((line) => !line.startsWith(GIVEN_ON_THE_CALL));
  return ofFiles.map((line) => line.slice(line.indexOf(SCOPE_END) + 1)).join("\n");
}

/** Whether the bare repository of a project is there, with its trunk, and names no program to run on files. */
async function repositoryOf(run: GitLook, project: ProjectConfig): Promise<Finding> {
  const about = { name: "repository", project: project.id, where: project.repository };
  if (!existsSync(project.repository)) {
    const seen = "The repository of the project is not there.";
    return { ...about, status: "wrong", seen, advice: howToMake(project) };
  }
  const bare = await inRepository(run, project, ["rev-parse", "--is-bare-repository"]);
  if (bare.output !== "true") {
    return {
      ...about,
      status: "wrong",
      seen: "The folder that the project names as its repository is no bare repository of git.",
      said: bare.output,
      advice:
        "Name in `repository` a bare repository that boros owns, never the folder or the data of a working copy.",
    };
  }
  const named = ["config", "--show-scope", "--name-only", "--get-regexp", PROGRAMS_ON_FILES];
  const programs = settingsNamedByFiles((await inRepository(run, project, named)).output);
  if (programs !== "") {
    return {
      ...about,
      status: "wrong",
      seen: "The configuration of the repository names a program that git runs on the files of a workspace.",
      said: programs,
      advice:
        "Take those settings out of the `config` of the repository. A file of the workspace says which files go through such a program, an agent writes that file, and boros runs git outside every sandbox.",
    };
  }
  if ((await trunkOf(run, project)) !== undefined) {
    return { ...about, status: "ok", seen: `The repository is there and holds the trunk ${project.trunk}.` };
  }
  if (project.remote !== undefined) {
    const seen = `The repository is there and holds no trunk ${project.trunk} yet: it comes from the remote when the first stream starts.`;
    return { ...about, status: "ok", seen };
  }
  const seen = `The repository is there and holds no branch ${project.trunk}, which the project names as its trunk.`;
  return { ...about, status: "wrong", seen, advice: howToMake(project) };
}

/** A commit id at the start of a line, as git lists what a remote holds. */
const LISTED = /^([0-9a-f]{40,64})\s/;

/** What each way the trunk here may stand to the branch of the remote means, said after the words that the remote answers. */
const STANDINGS = {
  "in step": "the trunk here holds what its branch holds",
  behind: "the trunk here is behind its branch, and moves when boros next reads the remote",
  ahead:
    "the trunk here holds work that its branch lacks, which boros sends there when it next reads the remote",
  unread:
    "its branch holds commits that were not read yet: whether they grew from the trunk here is known when boros next reads the remote",
} as const;

/**
 * How the trunk here stands to the commit that the branch of the remote is at, when both are known.
 * Nothing, when each holds what the other does not.
 */
async function standing(
  run: GitLook,
  project: ProjectConfig,
  ours: string,
  theirs: string,
): Promise<keyof typeof STANDINGS | undefined> {
  if (ours === theirs) return "in step";
  const grewFrom = (old: string, young: string) =>
    inRepository(run, project, ["merge-base", "--is-ancestor", old, young]);
  // A commit that was never read from the remote is not here to be compared with.
  if (!(await inRepository(run, project, ["cat-file", "-e", `${theirs}^{commit}`])).ok) return "unread";
  if ((await grewFrom(ours, theirs)).ok) return "behind";
  return (await grewFrom(theirs, ours)).ok ? "ahead" : undefined;
}

/** Whether the remote of a project answers a reading, and how the trunk here stands to its branch. */
async function remoteLook(run: GitLook, project: ProjectConfig, remote: Remote): Promise<Finding> {
  const about = { name: "remote", project: project.id };
  const wanted = ["ls-remote", "--", remote.url, branchRef(remote.branch)];
  const reach = { ...reachOf(process.env), ...allowProtocolAlone(protocolOfAddress(remote.url)) };
  const listed = await run([...credentialSettings(remote), ...wanted], reach);
  if (!listed.ok) {
    return {
      ...about,
      status: "wrong",
      seen: `The remote did not answer a reading of its branch ${remote.branch}.`,
      said: listed.output,
      advice:
        "Check the address in `remote.url`, that this machine reaches it, and that the program of `remote.credentials` hands over a secret that may read it.",
    };
  }
  const theirs = LISTED.exec(listed.output)?.[1];
  if (theirs === undefined) {
    return {
      ...about,
      status: "wrong",
      seen: `The remote answers and holds no branch ${remote.branch}, which is the trunk of the project there.`,
      advice: "Push the trunk to that branch of the remote, or correct `remote.branch` in the project file.",
    };
  }
  const ours = await trunkOf(run, project);
  if (ours === undefined) {
    const seen = `The remote answers, and its branch ${remote.branch} is read when the first stream starts.`;
    return { ...about, status: "ok", seen };
  }
  const stands = await standing(run, project, ours, theirs);
  if (stands !== undefined) {
    return { ...about, status: "ok", seen: `The remote answers, and ${STANDINGS[stands]}.` };
  }
  return {
    ...about,
    status: "wrong",
    seen: `The trunk ${project.trunk} here and the branch ${remote.branch} of the remote each hold what the other does not.`,
    said: `${ours} here and ${theirs} there`,
    advice:
      "Someone wrote the history of one of them again. Decide which of the two is right and make the other follow it by hand, with git: boros moves neither.",
  };
}

/** What a project that names no remote is told of it. */
function noRemote(project: ProjectConfig): Finding {
  const seen = "The project names no remote: its trunk moves in the repository of boros and nowhere else.";
  return { name: "remote", project: project.id, status: "absent", seen };
}

/**
 * Git as boros needs it: the program and its version, the bare repository of each project with its
 * trunk, and the remote of each project that names one. The remote is only read, the way git lists
 * what a remote holds: nothing is fetched into the repository, and nothing is ever pushed.
 */
export class GitCheckup implements Examinable {
  readonly about = "git";
  private readonly run: GitLook;

  constructor(run: GitLook = look) {
    this.run = run;
  }

  async examine({ projects }: Installed): Promise<Finding[]> {
    const ofEach = projects.map(async (project) => {
      const remote = remoteOf(project);
      return [
        await repositoryOf(this.run, project),
        remote === undefined ? noRemote(project) : await remoteLook(this.run, project, remote),
      ];
    });
    return [await gitItself(this.run), ...(await Promise.all(ofEach)).flat()];
  }
}
