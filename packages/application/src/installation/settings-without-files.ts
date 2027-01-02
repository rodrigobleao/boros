import type { CommitId, ProjectId } from "@boros/kernel";
import { saidBy } from "../log/troubles.ts";
import type { Workspaces } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Installed } from "./checkup.ts";
import { describePlaceOfFiles, followMovedFilesToToday, type PlaceOfFiles } from "./moved-files.ts";
import {
  listSettingsOfPolicy,
  listSettingsOfProject,
  type PlaceOfSetting,
  type WrittenSetting,
} from "./written-settings.ts";

export type FilesAndMovesOfTrunk = Pick<Workspaces, "listFilesOfTrunk" | "listMovesOldestFirst">;

type WhatSettingsAreReadFrom = Pick<
  Installed,
  "policy" | "writtenIsolation" | "projects" | "hasProjectNotRead"
>;

export type SettingWithoutFiles = {
  readonly setting: PlaceOfSetting;
  readonly pattern: string;
  readonly now: readonly { readonly project: ProjectId; readonly files: PlaceOfFiles }[];
};

export type PartOfTrunkNotRead = {
  readonly project: ProjectId;
  readonly part: "files" | "history";
  readonly why: string;
};

export type SettingsHeldToTrunks = {
  readonly written: number;
  readonly withoutFiles: readonly SettingWithoutFiles[];
  readonly undecided: number;
  readonly notRead: readonly PartOfTrunkNotRead[];
};

type TrunkRead = {
  readonly project: ProjectConfig;
  readonly commit: CommitId;
  readonly paths: readonly string[];
};

type HistoryRead = {
  readonly trunk: TrunkRead;
  readonly moves: Awaited<ReturnType<FilesAndMovesOfTrunk["listMovesOldestFirst"]>>;
};

function isHeldToTrunkOf({ setting }: WrittenSetting, project: ProjectId): boolean {
  return setting.kind !== "generated" || setting.project === project;
}

function splitByWhetherRead<Read extends object>(
  readings: readonly (Read | PartOfTrunkNotRead)[],
): { readonly read: readonly Read[]; readonly notRead: readonly PartOfTrunkNotRead[] } {
  return {
    read: readings.flatMap((reading) => ("why" in reading ? [] : [reading])),
    notRead: readings.flatMap((reading) => ("why" in reading ? [reading] : [])),
  };
}

async function readFilesOfProject(
  workspaces: FilesAndMovesOfTrunk,
  project: ProjectConfig,
): Promise<TrunkRead | PartOfTrunkNotRead> {
  try {
    return { project, ...(await workspaces.listFilesOfTrunk(project)) };
  } catch (failure) {
    return { project: project.id, part: "files", why: saidBy(failure) };
  }
}

async function readMovesOfProject(
  workspaces: FilesAndMovesOfTrunk,
  trunk: TrunkRead,
): Promise<HistoryRead | PartOfTrunkNotRead> {
  const { project, commit } = trunk;
  try {
    return { trunk, moves: await workspaces.listMovesOldestFirst(project, commit) };
  } catch (failure) {
    return { project: project.id, part: "history", why: saidBy(failure) };
  }
}

function hasFileInAnyTrunk(setting: WrittenSetting, trunks: readonly TrunkRead[]): boolean {
  return trunks.some(
    ({ project, paths }) => isHeldToTrunkOf(setting, project.id) && paths.some(setting.matchesPath),
  );
}

function listWhereFilesAreNow(
  setting: WrittenSetting,
  histories: readonly HistoryRead[],
): SettingWithoutFiles["now"] {
  return histories
    .filter(({ trunk }) => isHeldToTrunkOf(setting, trunk.project.id))
    .flatMap(({ trunk, moves }) => {
      const files = describePlaceOfFiles(followMovedFilesToToday(setting.matchesPath, moves, trunk.paths));
      return files === undefined ? [] : [{ project: trunk.project.id, files }];
    });
}

export async function findSettingsWithoutFiles(
  { workspaces }: { readonly workspaces: FilesAndMovesOfTrunk },
  { policy, writtenIsolation, projects, hasProjectNotRead }: WhatSettingsAreReadFrom,
): Promise<SettingsHeldToTrunks> {
  const ofPolicy = listSettingsOfPolicy(policy, writtenIsolation);
  const written = [...ofPolicy, ...projects.flatMap(listSettingsOfProject)];
  const toHold = written.filter(({ toCome }) => !toCome);
  const named = projects.filter(({ id }) => toHold.some((setting) => isHeldToTrunkOf(setting, id)));
  const files = splitByWhetherRead(
    await Promise.all(named.map((project) => readFilesOfProject(workspaces, project))),
  );

  const unmatched = toHold.filter((setting) => !hasFileInAnyTrunk(setting, files.read));
  const isAnyProjectUnknown = hasProjectNotRead || projects.length === 0;
  const isUndecided = (setting: WrittenSetting) =>
    (isAnyProjectUnknown && setting.setting.kind !== "generated") ||
    files.notRead.some(({ project }) => isHeldToTrunkOf(setting, project));
  const withoutFiles = unmatched.filter((setting) => !isUndecided(setting));

  const toSearch = files.read.filter(({ project }) =>
    withoutFiles.some((setting) => isHeldToTrunkOf(setting, project.id)),
  );
  const histories = splitByWhetherRead(
    await Promise.all(toSearch.map((trunk) => readMovesOfProject(workspaces, trunk))),
  );
  return {
    written: written.length,
    withoutFiles: withoutFiles.map((each) => ({
      setting: each.setting,
      pattern: each.pattern,
      now: listWhereFilesAreNow(each, histories.read),
    })),
    undecided: unmatched.length - withoutFiles.length,
    notRead: [...files.notRead, ...histories.notRead],
  };
}
