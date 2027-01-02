import {
  listWrittenRiskPatterns,
  matchesGlob,
  type Policy,
  type ProjectId,
  type RiskPatternSetting,
} from "@boros/kernel";
import type { Isolation } from "../agent/run-contract.ts";
import type { ProjectConfig } from "../project/project.ts";

const LISTS_OF_PATHS = ["writablePaths", "readablePaths", "deniedReadPaths", "protectedPaths"] as const;
type ListOfPaths = (typeof LISTS_OF_PATHS)[number];
type PathsOfIsolation = Pick<Isolation, ListOfPaths>;

export type WrittenIsolation = {
  readonly isolation: PathsOfIsolation;
  readonly isolationToCome: PathsOfIsolation;
};

export type PlaceOfSetting =
  | RiskPatternSetting
  | { readonly kind: `isolation.${ListOfPaths}` }
  | { readonly kind: "generated"; readonly project: ProjectId };

export type WrittenSetting = {
  readonly setting: PlaceOfSetting;
  readonly pattern: string;
  readonly toCome: boolean;
  readonly matchesPath: (path: string) => boolean;
};

const STARTS_OUTSIDE_REPOSITORY = /^[/~]/;

function foldPathInsideRepository(path: string): string | undefined {
  if (STARTS_OUTSIDE_REPOSITORY.test(path)) return undefined;
  const names: string[] = [];
  for (const name of path.split("/")) {
    if (name === "..") {
      if (names.pop() === undefined) return undefined;
    } else if (name !== "" && name !== ".") names.push(name);
  }
  return names.join("/");
}

function isFileOrFolderOfPath(named: string, path: string): boolean {
  return named === "" || path === named || path.startsWith(`${named}/`);
}

function listPathsOfIsolation(written: WrittenIsolation, list: ListOfPaths): WrittenSetting[] {
  return written.isolation[list].flatMap((pattern) => {
    const named = foldPathInsideRepository(pattern);
    if (named === undefined) return [];
    const toCome = written.isolationToCome[list].includes(pattern);
    const matchesPath = (path: string) => isFileOrFolderOfPath(named, path);
    return [{ setting: { kind: `isolation.${list}` }, pattern, toCome, matchesPath }];
  });
}

export function listSettingsOfPolicy(
  policy: Policy | undefined,
  isolation: WrittenIsolation | undefined,
): WrittenSetting[] {
  const ofRisk = policy === undefined ? [] : listWrittenRiskPatterns(policy.risk);
  return [
    ...ofRisk.map(({ setting, path: pattern, toCome }) => ({
      setting,
      pattern,
      toCome,
      matchesPath: (path: string) => matchesGlob(pattern, path),
    })),
    ...(isolation === undefined
      ? []
      : LISTS_OF_PATHS.flatMap((list) => listPathsOfIsolation(isolation, list))),
  ];
}

export function listSettingsOfProject({
  id,
  generated,
  generatedToCome = [],
}: ProjectConfig): WrittenSetting[] {
  return generated.map((pattern) => ({
    setting: { kind: "generated", project: id },
    pattern,
    toCome: generatedToCome.includes(pattern),
    matchesPath: (path) => path === pattern,
  }));
}
