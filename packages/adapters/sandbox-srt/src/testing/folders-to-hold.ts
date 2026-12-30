import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import type { FolderCommandsMayWrite } from "@boros/application/testing";

const LINKS_OF_MACOS = ["/tmp", "/var"];

export type FoldersToHold = {
  readonly root: string;
  readonly home: string;
  readonly workspace: string;
  readonly repository: string;
  readonly job: string;
  readonly elsewhere: string;
};

export function makeFoldersToHold(): FoldersToHold {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-folders-to-hold-")));
  const home = join(root, "home");
  const folders = {
    workspace: join(home, "workspace"),
    repository: join(home, "shop.git"),
    job: join(home, "jobs", "job-1"),
    elsewhere: join(home, "elsewhere"),
  };
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
  return { root, home, ...folders };
}

function nameThroughLinkOfSystem(folder: string): string {
  for (const link of LINKS_OF_MACOS) {
    const place = realpathSync(link);
    if (place !== link && folder.startsWith(`${place}/`)) return folder.replace(place, link);
  }
  const link = `${folder}-by-link`;
  if (!existsSync(link)) symlinkSync(folder, link);
  return link;
}

export function folderToChange(changed: FolderCommandsMayWrite, folders: FoldersToHold): string {
  const cache = join(folders.home, "cache");
  switch (changed) {
    case "the workspace":
      return folders.workspace;
    case "the temporary folder of the job":
      return join(folders.job, "tmp");
    case "a folder of the policy that is not there yet":
      return cache;
    case "a folder of the policy":
      mkdirSync(cache);
      return cache;
    case "a folder of the policy named through a link of the system":
      mkdirSync(cache);
      return nameThroughLinkOfSystem(cache);
  }
}

export function isolationThatOpens(changed: FolderCommandsMayWrite, folder: string) {
  const isOfPolicy = changed.startsWith("a folder of the policy");
  return { ...IsolationSchema.parse({}), writablePaths: isOfPolicy ? [folder] : [] };
}
