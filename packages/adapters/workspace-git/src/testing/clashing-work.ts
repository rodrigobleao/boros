import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { checkoutAt } from "../candidate/checkout.ts";
import { GitWorkspaces } from "../git-workspaces.ts";
import { type Bound, gitOutput } from "../shared/git.ts";

export type Change = Readonly<Record<string, string | Buffer | undefined>> | ((folder: string) => unknown);

export type ClashingWork = Readonly<{
  repository: string;
  checkout: Bound;
  base: CommitId;
  trunk: CommitId;
  work: CommitId;
}>;

export async function changeFolder(path: string, change: Change): Promise<void> {
  if (typeof change === "function") {
    await change(path);
    return;
  }
  for (const [name, content] of Object.entries(change)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    if (content === undefined) rmSync(join(path, name));
    else writeFileSync(join(path, name), content);
  }
}

async function commitChange(path: string, change: Change, message: string, day: number): Promise<CommitId> {
  await changeFolder(path, change);
  await gitOutput(path, ["add", "--all"]);
  await gitOutput(path, ["commit", "--quiet", "--message", message], undefined, {
    GIT_AUTHOR_NAME: "An agent",
    GIT_AUTHOR_EMAIL: "agent@example.com",
    GIT_AUTHOR_DATE: `2026-03-0${day}T10:00:00Z`,
    GIT_COMMITTER_DATE: `2026-03-0${day}T11:00:00Z`,
  });
  return CommitIdSchema.parse(await gitOutput(path, ["rev-parse", "HEAD"]));
}

export async function makeClashingWork(
  folder: string,
  start: Change,
  onTrunk: Change,
  ...ofStream: readonly Change[]
): Promise<ClashingWork> {
  const seed = join(folder, "seed");
  mkdirSync(seed, { recursive: true });
  await gitOutput(seed, ["init", "--quiet", "--initial-branch=main"]);
  const base = await commitChange(seed, start, "Start the project", 1);
  const repository = join(seed, ".git");
  const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  const { path } = await new GitWorkspaces(join(folder, "workspaces")).prepare(
    project,
    StreamIdSchema.parse("stream-1"),
  );
  const checkout = await checkoutAt(repository, path);
  if (!checkout) throw new Error(`The repository knows no workspace at ${path}.`);
  const trunk = await commitChange(seed, onTrunk, "Change the trunk", 2);
  let work = base;
  for (const [index, change] of ofStream.entries()) {
    work = await commitChange(path, change, `Step ${index + 1}\n\nWhy it was done.`, index + 3);
  }
  return { repository, checkout, base, trunk, work };
}
