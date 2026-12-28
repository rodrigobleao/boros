import { dirname } from "node:path";
import { gitOutput } from "@boros/workspace-git";

const BOROS_NAMES_PREFIX = "refs/boros/";
const RESTORED_NAMES_PREFIXES = ["refs/heads/", "refs/tags/", BOROS_NAMES_PREFIX];
const CLONE_BOROS_NAMES_TOO = `remote.origin.fetch=${BOROS_NAMES_PREFIX}*:${BOROS_NAMES_PREFIX}*`;

async function restoredNamesHeldBy(repository: string): Promise<string[]> {
  const listed = await gitOutput(repository, [
    "for-each-ref",
    "--format=%(refname)",
    ...RESTORED_NAMES_PREFIXES,
  ]);
  return listed.split("\n").filter((name) => name !== "");
}

export async function bundleRepositoryAndListNames(repository: string, bundle: string): Promise<string[]> {
  const before = await restoredNamesHeldBy(repository);
  await gitOutput(repository, ["bundle", "create", bundle, "--all"]);
  const after = new Set(await restoredNamesHeldBy(repository));
  // why: a name that came or went meanwhile may not be in the bundle; held by "passes its rehearsal when a name is removed and another is made while it is taken"
  return before.filter((name) => after.has(name));
}

export async function makeRepositoryFromBundle(bundle: string, repository: string): Promise<void> {
  const cloned = ["clone", "--quiet", "--bare", "--config", CLONE_BOROS_NAMES_TOO, bundle, repository];
  await gitOutput(dirname(bundle), cloned);
  // why: the bundle is no place to ever fetch from again; held by "brings back a name of a kind that no code knows, at its commit, and leaves no remote"
  await gitOutput(repository, ["remote", "remove", "origin"]);
}

export async function namesMissingFromRepository(
  repository: string,
  listed: readonly string[],
): Promise<string[]> {
  const held = new Set(await restoredNamesHeldBy(repository));
  return listed.filter((name) => !held.has(name));
}
