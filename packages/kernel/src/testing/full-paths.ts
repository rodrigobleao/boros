import type { Clashing } from "../plan/clashing-paths.ts";
import { MAX_CHANGED_PATH_CHARS, MAX_NAMED_JUDGES } from "../plan/risk.ts";
import type { Outside } from "../plan/step-paths.ts";

export function fullPaths(paths: readonly string[]): string[] {
  return paths.flatMap((path) =>
    Array.from({ length: MAX_NAMED_JUDGES + 1 }, (_, index) => {
      const folder = `${index}`.padEnd(MAX_CHANGED_PATH_CHARS - path.length - 1, "x");
      // why: the tier of a change may rest on the name of a file; held by "keep the tier that the change had: %s"
      return `${folder}/${path}`;
    }),
  );
}

export function fullCountedPaths(counted: Outside | Clashing, most: number): Outside & Clashing {
  const paths = fullPaths(counted.paths).slice(0, most);
  return { count: Math.max(counted.count, paths.length), paths };
}
