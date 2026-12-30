import { appendFileSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "../job-files.ts";

const SPAWNED_AT = new Date("2026-12-24T10:00:00.000Z");
const LAST_ALIVE_AT = new Date("2026-12-24T10:57:02.250Z");

export const LIFE_OF_LOST_JOB = { lastAliveAtMs: LAST_ALIVE_AT.getTime(), ranForMs: 3_422_250 };

export function leaveSignsOfLife(dir: string, lastAliveAt = LAST_ALIVE_AT): void {
  writeFileSync(join(dir, "alive"), "");
  utimesSync(join(dir, "alive"), lastAliveAt, lastAliveAt);
  utimesSync(join(dir, "spawned"), SPAWNED_AT, SPAWNED_AT);
}

export function leaveOutputOfStart(dir: string, start: string, before: string, printed: string): void {
  appendFileSync(join(dir, "output.log"), before);
  writeWhole(join(dir, "start.json"), { start, outputStartsAtByte: Buffer.byteLength(before) });
  appendFileSync(join(dir, "output.log"), printed);
}

export const lostStartsWrittenIn = (dir: string): unknown =>
  JSON.parse(readFileSync(join(dir, "lost.json"), "utf8"));
