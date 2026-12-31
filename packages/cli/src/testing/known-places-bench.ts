import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolationWhereLinksLead, isolationWithPlacesKept } from "../installation/known-places.ts";
import { settingsFrom } from "../installation/settings.ts";

type IsolationAsWritten = Readonly<Record<string, unknown>>;

export function fileOfKnownPlace(dataDir: string, name: string): string {
  return join(dataDir, "known-places", `${createHash("sha256").update(name).digest("hex")}.json`);
}

export function putLinkInPlaceOf(path: string, target: string): void {
  if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
  else rmSync(path, { recursive: true });
  symlinkSync(target, path);
}

type InstallationChosen = {
  readonly repositories?: readonly string[];
  readonly homeOfMachine?: string;
};

export function makeKnownPlacesBench(folderOfData = "data") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-known-places-")));
  const home = join(root, "home");
  const dataDir = join(root, folderOfData);
  const records = join(dataDir, "known-places");
  const [cache, elsewhere, keys] = [join(home, "cache"), join(home, "elsewhere"), join(home, ".ssh")];
  for (const made of [cache, elsewhere, keys]) mkdirSync(made, { recursive: true });

  const installationWith = ({ repositories = [], homeOfMachine = home }: InstallationChosen) => ({
    dataDir,
    machine: { home: homeOfMachine, execPath: "/usr/bin/node" },
    repositories,
  });

  function keep(isolation: IsolationAsWritten, chosen: InstallationChosen = {}) {
    const policy = settingsFrom({ isolation }).isolation;
    return isolationWithPlacesKept(policy, installationWith(chosen)).kept;
  }

  return {
    root,
    home,
    dataDir,
    records,
    cache,
    elsewhere,
    keys,
    keep,
    fileOf: (name: string) => fileOfKnownPlace(dataDir, name),
    lookWithoutWriting: (isolation: IsolationAsWritten) =>
      isolationWhereLinksLead(settingsFrom({ isolation }).isolation, installationWith({})),
    placesKept: (isolation: IsolationAsWritten, chosen?: InstallationChosen) => {
      const kept = keep(isolation, chosen);
      if (kept.kind === "unusable") throw new Error(kept.why);
      return kept.places;
    },
    foldersOfBoros: {
      [join(dataDir, "workspaces")]: join(dataDir, "workspaces"),
      [join(dataDir, "evidence")]: join(dataDir, "evidence"),
    },
    remove: () => {
      if (existsSync(records)) chmodSync(records, 0o700);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
