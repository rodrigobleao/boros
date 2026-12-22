import { mkdir, writeFile } from "node:fs/promises";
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
