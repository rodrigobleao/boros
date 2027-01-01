import { statSync } from "node:fs";

const CODES_OF_NOTHING_THERE = new Set(["ENOENT", "ENOTDIR"]);

const CODE_OF_NO_SUCH_PROCESS = "ESRCH";

const CODE_OF_TAKEN_NAME = "EEXIST";

function codeOfSystemError(error: unknown): unknown {
  return error instanceof Error ? Reflect.get(error, "code") : undefined;
}

export function isNothingThere(error: unknown): boolean {
  return CODES_OF_NOTHING_THERE.has(String(codeOfSystemError(error)));
}

export function isNoSuchProcess(error: unknown): boolean {
  return codeOfSystemError(error) === CODE_OF_NO_SUCH_PROCESS;
}

export function isNameTaken(error: unknown): boolean {
  return codeOfSystemError(error) === CODE_OF_TAKEN_NAME;
}

export function unlessNothingThere<Read, Otherwise>(
  read: () => Read,
  otherwise: Otherwise,
): Read | Otherwise {
  try {
    return read();
  } catch (error) {
    if (isNothingThere(error)) return otherwise;
    throw error;
  }
}

export function isAnythingAtPath(path: string): boolean {
  // why: existsSync takes a path that cannot be looked at for one where nothing is; held by "fails for a path that cannot be looked at"
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}
