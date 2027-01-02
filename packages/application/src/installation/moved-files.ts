const MOST_FILES_NAMED = 3;

type Move = { readonly from: string; readonly to: string };

export type PlaceOfFiles =
  | { readonly kind: "files"; readonly named: readonly string[]; readonly more: number }
  | { readonly kind: "folder"; readonly folder: string };

export function followMovedFilesToToday(
  matches: (path: string) => boolean,
  movesOldestFirst: readonly Move[],
  pathsOfToday: readonly string[],
): string[] {
  const followed = new Set<string>();
  for (const { from, to } of movesOldestFirst) {
    const wasFollowed = followed.delete(from);
    if (wasFollowed || matches(from)) followed.add(to);
  }
  return pathsOfToday.filter((path) => followed.has(path));
}

function findFolderSharedByFiles(paths: readonly string[]): string {
  const [first = [], ...others] = paths.map((path) => path.split("/"));
  const apart = first.findIndex((name, depth) => others.some((names) => names[depth] !== name));
  return first.slice(0, apart).join("/");
}

export function describePlaceOfFiles(paths: readonly string[]): PlaceOfFiles | undefined {
  if (paths.length === 0) return undefined;
  const named = paths.slice(0, MOST_FILES_NAMED);
  const more = paths.length - named.length;
  const folder = findFolderSharedByFiles(paths);
  return more > 0 && folder !== "" ? { kind: "folder", folder } : { kind: "files", named, more };
}
