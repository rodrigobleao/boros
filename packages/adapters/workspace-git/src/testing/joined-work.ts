import { join } from "node:path";
import { type CommitsOfJoining, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { GitWorkspaces } from "../git-workspaces.ts";
import { gitOutput } from "../shared/git.ts";
import { joinWorkWithTrunk } from "../trunk/join-work.ts";
import { type Change, type ClashingWork, changeFolder } from "./clashing-work.ts";

export function seedOfWork({ repository }: ClashingWork): string {
  return join(repository, "..");
}

export async function commitOnTrunk(sides: ClashingWork, change: Change, message: string): Promise<CommitId> {
  const seed = seedOfWork(sides);
  await changeFolder(seed, change);
  await gitOutput(seed, ["add", "--all"]);
  await gitOutput(seed, ["commit", "--quiet", "--message", message]);
  return CommitIdSchema.parse(await gitOutput(seed, ["rev-parse", "HEAD"]));
}

export async function joinWorkOn(sides: ClashingWork, trunk: CommitId = sides.trunk) {
  const joined = await joinWorkWithTrunk(sides.checkout, [], { work: sides.work, trunk });
  if (joined.kind !== "joined") throw new Error("Nothing was joined.");
  return { joining: { head: joined.head, from: sides.work, onto: trunk }, places: joined.places };
}

export function readJoinedPlacesByNextBoros(
  sides: ClashingWork,
  joining: CommitsOfJoining,
  more: Partial<ProjectConfig> = {},
) {
  const { repository } = sides;
  const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  const boros = new GitWorkspaces(join(seedOfWork(sides), "..", "workspaces"));
  return boros.readJoinedPlaces({ ...project, ...more }, joining);
}

export function plainSubjects(...texts: readonly string[]) {
  return texts.map((text) => ({ kind: "text", text }));
}
