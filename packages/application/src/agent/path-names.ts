export const HOME_AS_WRITTEN_IN_PATH = "~";

const HOME_THAT_BEGINS_PATH = /^~(?=\/|$)/;

function foldAbsolutePath(path: string): string {
  const names: string[] = [];
  for (const name of path.split("/")) {
    if (name === "..") names.pop();
    else if (name !== "" && name !== ".") names.push(name);
  }
  return names.map((name) => `/${name}`).join("");
}

export function foldPathName(path: string, home: string): string {
  const whole = path.replace(HOME_THAT_BEGINS_PATH, () => home);
  return whole.startsWith("/") ? foldAbsolutePath(whole) : whole;
}

export type PlacesOfPaths = {
  readonly home: string;
  readonly foldersRelativePathsStartIn: readonly string[];
};

export function listNamesOfPath(
  path: string,
  { home, foldersRelativePathsStartIn }: PlacesOfPaths,
): string[] {
  const name = foldPathName(path, home);
  if (name === "" || name.startsWith("/")) return [name];
  return [name, ...foldersRelativePathsStartIn.map((start) => foldAbsolutePath(`${start}/${name}`))];
}
