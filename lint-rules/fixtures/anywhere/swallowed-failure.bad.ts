import { readFileSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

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

export function textOrNothing(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch { return undefined; } // expect: boros/no-swallowed-failure
}

export function removed(path: string): boolean {
  try {
    rmSync(path);
    return true;
  } catch (_error) { return false; } // expect: boros/no-swallowed-failure
}

export function removeIfItCan(path: string): void {
  try {
    rmSync(path);
  } catch { return; } // expect: boros/no-swallowed-failure
}

export function sizeOf(path: string): number {
  try {
    return readFileSync(path).length;
  } catch { return -1; } // expect: boros/no-swallowed-failure
}

export function inspected(path: string, inspect: (path: string) => unknown): unknown {
  try { return inspect(path); } catch { return 0; } // expect: boros/no-swallowed-failure
}

export function measured(path: string, measure: (path: string) => bigint): bigint {
  try {
    return measure(path);
  } catch { // expect: boros/no-swallowed-failure
    return 0n; // expect: boros/no-loose-number
  }
}

export function described(path: string, describe: (path: string) => string | null): string | null {
  try { return describe(path); } catch { return null; } // expect: boros/no-swallowed-failure
}

export function titled(path: string, title: (path: string) => string): string {
  try { return title(path); } catch { return `untitled`; } // expect: boros/no-swallowed-failure
}

export async function namesIn(folder: string): Promise<string[]> {
  return await readdir(folder).catch(() => []); // expect: boros/no-swallowed-failure
}

export async function textOf(path: string): Promise<string> {
  return await readFile(path, "utf8").catch(() => ""); // expect: boros/no-swallowed-failure
}

export async function namesFrom(folder: string): Promise<string[]> {
  return await readdir(folder).catch((_error: unknown) => { return []; }); // expect: boros/no-swallowed-failure
}

export async function namesAsked(folder: string): Promise<string[]> {
  return await readdir(folder).catch(async function nothing() { return []; }); // expect: boros/no-swallowed-failure
}

export async function recordOf(reading: Promise<object>): Promise<object> {
  return await reading.catch(() => ({})); // expect: boros/no-swallowed-failure
}
