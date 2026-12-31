import { doPathsOverlap, foldAbsolutePath, listNamesOfPath, type PlacesOfPaths } from "./path-names.ts";

type PathsOfIsolation = Readonly<
  Record<"writablePaths" | "deniedReadPaths" | "protectedPaths", readonly string[]>
>;

export type PlacesOfMachine = PlacesOfPaths & {
  readonly repositories: readonly string[];
  readonly placeOf?: ((wholeName: string) => string | null) | undefined;
};

type NamesOfPath = (path: string) => readonly string[];

function namesAndPlacesOn(machine: PlacesOfMachine): NamesOfPath {
  return (path) => {
    const names = listNamesOfPath(path, machine);
    const places = names
      .filter((name) => name.startsWith("/"))
      .map((name) => machine.placeOf?.(name) ?? name)
      .map(foldAbsolutePath);
    return [...names, ...places];
  };
}

function explainWhatWritablePathOpens(
  writable: string,
  { deniedReadPaths, protectedPaths }: PathsOfIsolation,
  { home, repositories }: PlacesOfMachine,
  namesOf: NamesOfPath,
): string | undefined {
  const names = namesOf(writable);
  if (namesOf(home).some((homeName) => names.some((name) => `${homeName}/`.startsWith(`${name}/`))))
    return `it is, or holds, the home of the user, ${home}`;
  const closed = [
    ...deniedReadPaths.map((path) => ({ path, rule: "no run may read" })),
    ...[...protectedPaths, ...repositories].map((path) => ({ path, rule: "no run may write" })),
  ];
  const opened = closed.find(({ path }) =>
    namesOf(path).some((shut) => names.some((name) => doPathsOverlap(name, shut))),
  );
  return opened && `it is, holds or lies in ${opened.path}, which ${opened.rule}`;
}

export function explainWritablePathsThatOpenClosed(
  isolation: PathsOfIsolation,
  machine: PlacesOfMachine,
): string[] {
  const namesOf: NamesOfPath = (path) => listNamesOfPath(path, machine);
  return isolation.writablePaths.flatMap((writable) => {
    const byName = explainWhatWritablePathOpens(writable, isolation, machine, namesOf);
    if (byName !== undefined) return [`${writable} cannot be opened to write: ${byName}.`];
    const byPlace = explainWhatWritablePathOpens(writable, isolation, machine, namesAndPlacesOn(machine));
    if (byPlace === undefined) return [];
    return [`${writable} cannot be opened to write: where links lead, ${byPlace}.`];
  });
}
