import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { checkUp, type Finding, type Installed } from "@boros/application";
import { OpenedFoldersCheckup } from "../doctor/doctor-opened-folders.ts";
import { makeKnownPlacesBench } from "./known-places-bench.ts";

export const OPENED_FOLDERS = "folders opened to write";

export function tellAllRight(seen: string): Finding {
  return { name: OPENED_FOLDERS, status: "ok", seen };
}

export function makeOpenedFoldersBench() {
  const bench = makeKnownPlacesBench();
  const { dataDir, home } = bench;
  const part = new OpenedFoldersCheckup(dataDir, { home, execPath: "/usr/bin/node" });
  const lookWith = (installed: Installed): Promise<Finding[]> => checkUp([part], installed);
  return {
    ...bench,
    part,
    lookWith,
    look: (isolation: Parameters<typeof bench.keep>[0]) =>
      lookWith({ projects: [], isolation: bench.lookWithoutWriting(isolation) }),
    makeWorkspace: (stream: string): string => {
      const workspace = join(dataDir, "workspaces", stream);
      mkdirSync(workspace, { recursive: true });
      return workspace;
    },
  };
}
