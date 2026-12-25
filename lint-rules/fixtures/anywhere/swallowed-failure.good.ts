import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";

type Read = { kind: "read"; text: string } | { kind: "absent" };

const NO_SUCH_PROCESS_CODE = "ESRCH";

function failedWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isAbsence(error: unknown): boolean {
  return failedWithCode(error, "ENOENT");
}

export function settings(path: string): Read {
  try {
    return { kind: "read", text: readFileSync(path, "utf8") };
  } catch (error) {
    if (isAbsence(error)) return { kind: "absent" };
    throw error;
  }
}

export function ended(stop: () => void): "already_ended" | "ended" {
  try {
    stop();
    return "ended";
  } catch (error) {
    if (failedWithCode(error, NO_SUCH_PROCESS_CODE)) return "already_ended";
    throw error;
  }
}

export function readOrTold(path: string): Read | { kind: "unreadable"; path: string } {
  try {
    return { kind: "read", text: readFileSync(path, "utf8") };
  } catch {
    return { kind: "unreadable", path };
  }
}

export async function namesIn(folder: string): Promise<string[]> {
  return await readdir(folder).catch((error: unknown) => {
    if (isAbsence(error)) return [];
    throw error;
  });
}

export async function namesOrTold(folder: string): Promise<string[]> {
  return await readdir(folder).catch((error: unknown) => [`${folder}: ${String(error)}`]);
}

export async function settle(work: Promise<void>): Promise<void> {
  await work.catch(() => undefined);
}
