import { lstat, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Clock, type ProjectConfig, saidBy, type Troubles } from "@boros/application";
import { type Instant, InstantSchema, type StreamId } from "@boros/kernel";
import { checkoutAt, forgetRecordsOfStreamWithoutFolder } from "./checkout.ts";
import type { Bound } from "./git.ts";
import { removeFolder } from "./remove.ts";
import { isShelved } from "./shelf.ts";

// why: the name of a stream starts with a letter or a digit, so no stream can have a name that starts with a dot; held by "keeps the folder that was there aside, with its work, and tells it once"
const MOVED_ASIDE_PREFIX = ".moved-aside-";

const ABSENT_CODE = "ENOENT";

const MACHINE_CLOCK: Clock = { now: () => InstantSchema.parse(Date.now()) };

export type FoldersMovedAside = { readonly troubles?: Troubles; readonly clock?: Clock };

type PlaceOfWorkspace = {
  readonly project: ProjectConfig;
  readonly stream: StreamId;
  readonly path: string;
  readonly branch: string;
};

async function isEntryAtPath(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (failure) {
    if (failure instanceof Error && "code" in failure && failure.code === ABSENT_CODE) return false;
    throw failure;
  }
}

function momentInFolderName(moment: Instant): string {
  return new Date(moment).toISOString().replaceAll(":", "-");
}

async function freePlaceAside({ stream, path }: PlaceOfWorkspace, moment: Instant): Promise<string> {
  const named = join(dirname(path), `${MOVED_ASIDE_PREFIX}${stream}-${momentInFolderName(moment)}`);
  for (let copy = 1; ; copy += 1) {
    const place = copy === 1 ? named : `${named}-${copy}`;
    if (!(await isEntryAtPath(place))) return place;
  }
}

async function moveUnknownFolderAside(place: PlaceOfWorkspace, aside: FoldersMovedAside): Promise<void> {
  const { project, stream, path } = place;
  const moved = await freePlaceAside(place, (aside.clock ?? MACHINE_CLOCK).now());
  try {
    await rename(path, moved);
  } catch (failure) {
    const left = `The folder ${path}, at the place of the workspace of the stream ${stream}, which the repository does not know, could not be moved aside to ${moved}, and is left where it is`;
    throw new Error(`${left}: ${saidBy(failure)}`);
  }
  aside.troubles?.tell(`the workspace of the stream ${stream} of the project ${project.id}`, [
    `The folder ${path} was found at the place of the workspace of the stream ${stream} of the project ${project.id}, and the repository did not know it. It is now at ${moved}, where boros leaves it for its owner to look at and remove.`,
  ]);
}

export async function clearPlaceUnlessWorkspaceIsThere(
  place: PlaceOfWorkspace,
  aside: FoldersMovedAside,
): Promise<Bound | undefined> {
  const { project, stream, path, branch } = place;
  const known = await checkoutAt(project.repository, path);
  if (known && !(await isShelved({ repository: project.repository, branch }))) return known;
  if (!known && (await isEntryAtPath(path))) await moveUnknownFolderAside(place, aside);
  await removeFolder(path);
  await forgetRecordsOfStreamWithoutFolder(project.repository, stream);
  return undefined;
}
