import { existsSync, rmdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Finding,
  findingOfRehearsal,
  type GateRunner,
  type Installed,
  type Isolation,
  listenForStop,
  NAME_OF_REHEARSAL_FINDING,
  type OrderToStop,
  type ProjectConfig,
  type Rehearsal,
  rehearseTrunk,
  saidBy,
  splitIntoVisibleLines,
  type Troubles,
} from "@boros/application";
import { failedWith } from "@boros/kernel";
import { EXPORTS_FOLDER } from "@boros/workspace-git";
import { EVIDENCE_FOLDER, WORKSPACES_FOLDER } from "../constants.ts";
import { makeDataFolder } from "../installation/folders.ts";
import { type Holder, takeRehearsalLock, workingIn } from "../installation/instance-lock.ts";
import { IDS } from "../shared/ids.ts";
import { TroublesSaidOnce } from "../shared/troubles.ts";
import { makeWorkspacesAndGates, makeWorkspacesOfDataFolder } from "./compose.ts";

const FOLDERS_OF_WORKSPACES_AND_GATES_DEEPEST_FIRST = [
  join(WORKSPACES_FOLDER, EXPORTS_FOLDER),
  WORKSPACES_FOLDER,
  EVIDENCE_FOLDER,
];

const FILE_OF_EVERY_BARE_REPOSITORY = "HEAD";

const NOT_EMPTY_CODE = "ENOTEMPTY";

const POLICY_NOT_READ: Finding = {
  name: NAME_OF_REHEARSAL_FINDING,
  status: "wrong",
  seen: "The policy could not be read, so how the gates would be held is not known and nothing was rehearsed.",
  advice: "Correct the policy file, then ask for the rehearsal again.",
};

type RehearsalsToMake = {
  readonly dataDir: string;
  readonly projects: readonly ProjectConfig[];
  readonly isolation: Isolation;
  readonly troubles: Troubles;
  readonly stop: OrderToStop;
};

function tellRehearsalUnderWay({ pid }: Holder): Finding {
  return {
    name: NAME_OF_REHEARSAL_FINDING,
    status: "warn",
    seen: `Another rehearsal is under way in the data folder, in process ${pid}, so nothing was rehearsed.`,
    advice: "Wait until that process ends, then ask for the rehearsal again.",
  };
}

function tellDataFolderThatRefused(dataDir: string, failure: unknown): Finding {
  return {
    name: NAME_OF_REHEARSAL_FINDING,
    where: dataDir,
    status: "wrong",
    seen: "The rehearsal could not work in the data folder.",
    said: saidBy(failure),
    advice:
      "Mend what the reason names: the user that runs boros has to be able to make, read and remove files in the data folder. Then ask for the rehearsal again.",
  };
}

function takeOutTerminalSequences(finding: Finding): Finding {
  if (finding.said === undefined) return finding;
  return { ...finding, said: splitIntoVisibleLines(finding.said).join("\n") };
}

function foldersMissingUpFrom(folder: string): string[] {
  return existsSync(folder) ? [] : [folder, ...foldersMissingUpFrom(dirname(folder))];
}

function removeFolderUnlessUsed(folder: string): void {
  try {
    rmdirSync(folder);
  } catch (failure) {
    if (!failedWith(failure, NOT_EMPTY_CODE)) throw failure;
  }
}

async function removeFoldersAfterWork(
  foldersDeepestFirst: readonly string[],
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } finally {
    for (const folder of foldersDeepestFirst) if (existsSync(folder)) removeFolderUnlessUsed(folder);
  }
}

async function rehearseProject(
  { dataDir, troubles, stop }: RehearsalsToMake,
  gates: GateRunner,
  project: ProjectConfig,
): Promise<Rehearsal> {
  if (stop.isTold()) return { kind: "not_begun" };
  // why: the workspaces make their folder of gits at work also where no repository is, and boros init then refuses the place; held by "makes nothing where the repository of a project is not there"
  if (!existsSync(join(project.repository, FILE_OF_EVERY_BARE_REPOSITORY))) {
    const why = `There is no bare repository at ${project.repository}.`;
    return { kind: "not_made_ready", missing: "workspace", why, cleaning: { kind: "nothing_left" } };
  }
  // why: a boros may have started while the project before was rehearsed, and its locks are not to be removed; held by "leaves the lock of a boros that started while the project before was rehearsed"
  const otherBoros = (await workingIn(dataDir)) === undefined ? undefined : "may be at work";
  const workspaces = makeWorkspacesOfDataFolder({ dataDir, troubles, otherBoros });
  return rehearseTrunk({ workspaces, gates, ids: IDS }, project, stop.told);
}

async function rehearseUnderLock(
  rehearsals: RehearsalsToMake,
  tell: (finding: Finding) => void,
): Promise<void> {
  const { dataDir, projects, isolation } = rehearsals;
  const lock = await takeRehearsalLock(dataDir);
  if (lock.status === "held") return tell(tellRehearsalUnderWay(lock.holder));
  const folders = FOLDERS_OF_WORKSPACES_AND_GATES_DEEPEST_FIRST.map((name) => join(dataDir, name));
  const missing = folders.filter((folder) => !existsSync(folder));
  try {
    await removeFoldersAfterWork(missing, async () => {
      // why: the gates learn where each folder leads when they are made, and a gate of the project before may have left a link there; held by "is not started once $folder became a link while the project before was rehearsed"
      const { gates } = makeWorkspacesAndGates({ dataDir, projects, isolationOfPolicy: isolation });
      for (const project of projects) {
        tell(findingOfRehearsal(await rehearseProject(rehearsals, gates, project), project));
      }
    });
  } finally {
    lock.release();
  }
}

export async function rehearseProjectsOnTheirTrunk(
  folderOfData: string,
  { projects, isolation }: Installed,
  toldToStop: Promise<unknown>,
): Promise<Finding[]> {
  if (isolation === undefined) return [POLICY_NOT_READ];
  const dataDir = resolve(folderOfData);
  const stop = await listenForStop(toldToStop);
  const rehearsals = { dataDir, projects, isolation, troubles: new TroublesSaidOnce(), stop };
  const findings: Finding[] = [];
  try {
    await removeFoldersAfterWork(foldersMissingUpFrom(dataDir), async () => {
      makeDataFolder(dataDir);
      await rehearseUnderLock(rehearsals, (finding) => findings.push(finding));
    });
  } catch (failure) {
    findings.push(tellDataFolderThatRefused(dataDir, failure));
  }
  return findings.map(takeOutTerminalSequences);
}
