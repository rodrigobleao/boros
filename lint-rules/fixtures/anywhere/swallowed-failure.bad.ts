import { readFileSync, rmSync } from "node:fs";

export function settings(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {} // expect: boros/no-swallowed-failure
  return "";
}

export function clean(path: string): void {
  try {
    rmSync(path);
  } catch (_error) {   } // expect: boros/no-swallowed-failure
}
