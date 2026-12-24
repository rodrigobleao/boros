import type { Finding } from "../finding.ts";

export const UNOBSERVABLE_COUNTS_PATH = "tools/verify/src/checks/unobservable-counts.ts";

export const KINDS_OF_UNOBSERVABLE_LINE = ["quiet", "encoding", "duration", "order", "fence"] as const;

export const LINE_KEPT_FOR_THE_TYPES = "types";

const MARKER_ALONE_ON_ITS_LINE = /^\s*\/\/ unobservable: (.*)/;

const KIND_BEFORE_THE_REASON = /^([a-z]+): /;

const FOLDER_OF_THE_CODE_OF_A_PACKAGE = "/src/";

export const UNOBSERVABLE_LINES_ALLOWED: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "packages/adapters/gates-command": { types: 1 },
  "packages/adapters/issues-github": { duration: 2, quiet: 1 },
  "packages/adapters/runtime-claude": { duration: 1, types: 1 },
  "packages/adapters/workspace-git": { duration: 3, encoding: 2, fence: 14, types: 1 },
  "packages/api": { encoding: 1, types: 1 },
  "packages/application": { duration: 1, encoding: 1, fence: 1, types: 7 },
  "packages/cli": { encoding: 6, fence: 3, quiet: 1 },
  "tools/mutation": { duration: 1, encoding: 1, fence: 4, order: 3, quiet: 1, types: 2 },
  "tools/sweep": { fence: 1, types: 2 },
  "tools/verify": { types: 1 },
};

export type FileOfCode = Readonly<{ path: string; text: string }>;

type Marker = Readonly<{ path: string; line: number; kind: string | undefined }>;

function isKnownKind(kind: string): boolean {
  return kind === LINE_KEPT_FOR_THE_TYPES || KINDS_OF_UNOBSERVABLE_LINE.some((known) => known === kind);
}

function kindNamedByReason(reason: string): string | undefined {
  const named = KIND_BEFORE_THE_REASON.exec(reason)?.[1];
  return named !== undefined && isKnownKind(named) ? named : undefined;
}

function markersInFile({ path, text }: FileOfCode): Marker[] {
  return text.split("\n").flatMap((line, index) => {
    const reason = MARKER_ALONE_ON_ITS_LINE.exec(line)?.[1];
    return reason === undefined ? [] : [{ path, line: index + 1, kind: kindNamedByReason(reason) }];
  });
}

function packageOfPath(path: string): string {
  const codeStarts = path.indexOf(FOLDER_OF_THE_CODE_OF_A_PACKAGE);
  return codeStarts === -1 ? path : path.slice(0, codeStarts);
}

export function countUnobservableLinesByPackage(
  files: readonly FileOfCode[],
): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const { path, kind } of files.flatMap(markersInFile)) {
    if (kind === undefined) continue;
    const ofPackage = counts.get(packageOfPath(path)) ?? new Map<string, number>();
    ofPackage.set(kind, (ofPackage.get(kind) ?? 0) + 1);
    counts.set(packageOfPath(path), ofPackage);
  }
  return counts;
}

function markerWithoutKindFinding({ path, line }: Marker): Finding {
  return {
    rule: "boros/unobservable-kind",
    where: `${path}:${line}`,
    problem:
      "This line says that no test can see the line below it go wrong, and does not say which kind of line that is.",
    fix: `Say which kind of line this is, as \`// unobservable: <kind>: <reason>\`: ${KINDS_OF_UNOBSERVABLE_LINE.join(", ")}. A line that is there for the compiler is none of them: make the type say what is true and delete the line.`,
  };
}

function countAboveAllowedFinding(where: string, kind: string, count: number, allowed: number): Finding {
  return {
    rule: "boros/unobservable-count",
    where,
    problem: `Lines of the kind ${kind} that say no test can see them go wrong: ${count} here, and at most ${allowed} may be.`,
    fix: `Write the test that sees the line go wrong, or make the code simpler so that the line goes. The numbers allowed are in ${UNOBSERVABLE_COUNTS_PATH}, they only go down, and the one of the kind ${LINE_KEPT_FOR_THE_TYPES} never goes up.`,
  };
}

export function unobservableLineFindings(
  files: readonly FileOfCode[],
  allowed: Readonly<Record<string, Readonly<Record<string, number>>>>,
): Finding[] {
  const withoutKind = files
    .flatMap(markersInFile)
    .filter((marker) => marker.kind === undefined)
    .map(markerWithoutKindFinding);
  const aboveAllowed = [...countUnobservableLinesByPackage(files)].flatMap(([where, kinds]) =>
    [...kinds].flatMap(([kind, count]) => {
      const most = allowed[where]?.[kind] ?? 0;
      return count > most ? [countAboveAllowedFinding(where, kind, count, most)] : [];
    }),
  );
  return [...withoutKind, ...aboveAllowed];
}
