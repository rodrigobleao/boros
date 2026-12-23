import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProjectConfig } from "@boros/application";
import { gitOutput } from "@boros/workspace-git";

export type Initiation =
  | { readonly kind: "made"; readonly path: string }
  | { readonly kind: "no-remote" }
  | { readonly kind: "not-empty"; readonly path: string };

/**
 * Makes the empty bare repository of a project that names a remote, opening on its trunk. The trunk
 * itself comes from the remote when the first stream starts, so this never reaches the remote.
 * It touches nothing where there already is something.
 */
export async function initialize(project: ProjectConfig): Promise<Initiation> {
  if (project.remote === undefined) return { kind: "no-remote" };
  const path = project.repository;
  if (existsSync(path) && readdirSync(path).length > 0) return { kind: "not-empty", path };
  const existed = existsSync(path);
  mkdirSync(dirname(path), { recursive: true });
  try {
    // unobservable: gitOutput captures what git prints, so --quiet only silences text that nobody reads.
    await gitOutput(dirname(path), ["init", "--bare", "--quiet", `--initial-branch=${project.trunk}`, path]);
  } catch (error) {
    // git may leave half a repository when it refuses, and the next run would then find the folder not empty.
    if (existed) for (const entry of readdirSync(path)) rmSync(join(path, entry), { recursive: true });
    // unobservable: force only matters when git failed before it made the folder, which no trunk name makes happen.
    else rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return { kind: "made", path };
}
