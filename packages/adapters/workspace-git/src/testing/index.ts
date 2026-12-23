import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitOutput } from "../git.ts";

/**
 * Creates a bare repository with one commit on `main` that holds the given files, the way boros
 * holds the repository of a project. Answers its path.
 */
export async function createRepository(root: string, files: Record<string, string>): Promise<string> {
  const seed = join(root, "seed");
  const repository = join(root, "project.git");
  await mkdir(seed, { recursive: true });
  await gitOutput(seed, ["init", "--quiet", "--initial-branch=main"]);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(seed, path)), { recursive: true });
    await writeFile(join(seed, path), content);
  }
  await gitOutput(seed, ["add", "--all"]);
  await gitOutput(seed, ["commit", "--quiet", "--message", "Start the project"]);
  await gitOutput(root, ["clone", "--quiet", "--bare", seed, repository]);
  return repository;
}

export function fileAt(repository: string, ref: string, path: string): Promise<string> {
  return gitOutput(repository, ["show", `${ref}:${path}`]);
}

/** The first line of each commit message from the tip of `ref` back to the first commit. */
export async function subjectsOf(repository: string, ref: string): Promise<string[]> {
  return (await gitOutput(repository, ["log", "--format=%s", ref])).split("\n");
}

/** The whole message of the commit at the tip of `ref`. */
export function messageAt(repository: string, ref: string): Promise<string> {
  return gitOutput(repository, ["log", "-1", "--format=%B", ref]);
}

export function commitAt(repository: string, ref: string): Promise<string> {
  return gitOutput(repository, ["rev-parse", ref]);
}

/** The branches of a repository whose names match a pattern, one for each line. Nothing when there is none. */
export function branchesOf(repository: string, pattern: string): Promise<string> {
  return gitOutput(repository, ["branch", "--list", "--format=%(refname:short)", pattern]);
}

/** A second bare repository that holds what the first one holds: the place where a project is kept. */
export async function createRemote(root: string, repository: string): Promise<string> {
  const remote = join(root, "remote.git");
  await gitOutput(root, ["clone", "--quiet", "--bare", repository, remote]);
  return remote;
}

/**
 * Someone else changes a file of the project, from a copy of their own, and puts the commit on a
 * branch of the remote. The commit grows from `main` as the remote holds it. Answers the commit.
 */
export async function pushedElsewhere(
  root: string,
  remote: string,
  file: string,
  content: string,
  branch = "main",
): Promise<string> {
  const copy = join(root, "elsewhere");
  await rm(copy, { recursive: true, force: true });
  await gitOutput(root, ["clone", "--quiet", "--branch", "main", remote, copy]);
  await writeFile(join(copy, file), content);
  await gitOutput(copy, ["add", "--all"]);
  await gitOutput(copy, ["commit", "--quiet", "--message", `Change ${file} elsewhere`]);
  await gitOutput(copy, ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);
  return gitOutput(copy, ["rev-parse", "HEAD"]);
}

/**
 * Makes a remote run a script on every commit it is sent, before it takes any. The script decides:
 * the remote takes what it was sent only when the script ends well.
 */
export async function receivingWith(remote: string, script: string): Promise<void> {
  const hook = join(remote, "hooks", "pre-receive");
  await mkdir(dirname(hook), { recursive: true });
  await writeFile(hook, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** Commits everything in a workspace the way an agent would: with the git of the folder, under its own name. */
export async function commitLikeARun(path: string, message: string): Promise<void> {
  await gitOutput(path, ["add", "--all"]);
  await gitOutput(path, [
    "-c",
    "user.name=An agent",
    "-c",
    "user.email=agent@example.com",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
}

/**
 * Puts a program named `git` before the real one, for every call that boros makes until it is taken
 * away. The program runs a piece of shell before the real git and another after it, and ends the
 * way the real git ended, unless the piece before ends the call itself. A piece reads what git was
 * asked as `$*`, reaches the real git as `$REAL_GIT`, and has the variables that boros gave the
 * call: it is how a test does, at one exact moment, what another git would do there. What a piece
 * prints is taken for what git printed. Answers how to take the program away again.
 */
export function watchingGit(folder: string, pieces: { before?: string; after?: string }): () => void {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const path = process.env["PATH"] ?? "";
  mkdirSync(folder, { recursive: true });
  const lines = [
    "#!/bin/sh",
    `REAL_GIT='${real}'`,
    pieces.before ?? "",
    '"$REAL_GIT" "$@"',
    "status=$?",
    pieces.after ?? "",
    "exit $status",
  ];
  writeFileSync(join(folder, "git"), `${lines.join("\n")}\n`, { mode: 0o755 });
  process.env["PATH"] = `${folder}:${path}`;
  return () => {
    process.env["PATH"] = path;
  };
}

/**
 * The commits of a range, oldest first, each as its lines: who wrote it, when it was written, when
 * it was committed, and its message. What a commit stands on is not among them.
 */
export async function writtenIn(repository: string, range: string): Promise<string[][]> {
  const asked = ["log", "--reverse", "--format=%an <%ae>%n%aI%n%cI%n%B%x00", range];
  const entries = (await gitOutput(repository, asked)).split("\0");
  return entries.map((entry) => entry.trim().split("\n")).filter(([by]) => by !== "");
}

/** The commits of a range, oldest first, each with the commits it stands on after it. */
export async function parentsIn(repository: string, range: string): Promise<string[][]> {
  const listed = await gitOutput(repository, ["rev-list", "--reverse", "--parents", range]);
  return listed.split("\n").map((line) => line.split(" "));
}
