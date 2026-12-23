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
