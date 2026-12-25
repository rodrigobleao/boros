import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const AT_WORK = "boros-at-work";

export async function gone(): Promise<number | undefined> {
  const child = spawn("true");
  await once(child, "exit");
  return child.pid;
}

export function onRecord(place: string, child: ChildProcess, startedBy: number | undefined): string {
  const record = join(place, AT_WORK, `${child.pid}.${startedBy}`);
  writeFileSync(record, "");
  return record;
}

export function locked(paths: string[]): string[] {
  for (const path of paths) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  return paths;
}
