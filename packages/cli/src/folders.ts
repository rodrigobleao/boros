import { existsSync } from "node:fs";
import { dirname } from "node:path";

/** The nearest folder above a path that is there. The root of the system always is. */
export function nearestAbove(path: string): string {
  const above = dirname(path);
  return existsSync(above) ? above : nearestAbove(above);
}
