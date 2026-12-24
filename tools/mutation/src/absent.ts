import { statSync } from "node:fs";

/** What the system says when nothing is at a path: no such entry, or a file where a folder was expected. */
const CODES_OF_NOTHING_THERE = new Set(["ENOENT", "ENOTDIR"]);

/** What the system says when a process, or a group of them, is not there any more. */
const CODE_OF_NO_SUCH_PROCESS = "ESRCH";

function codeOf(error: unknown): unknown {
  return error instanceof Error ? Reflect.get(error, "code") : undefined;
}

/** Whether a failure means that nothing is at the path, and not that what is there could not be read. */
export function isNothingThere(error: unknown): boolean {
  return CODES_OF_NOTHING_THERE.has(String(codeOf(error)));
}

export function isNoSuchProcess(error: unknown): boolean {
  return codeOf(error) === CODE_OF_NO_SUCH_PROCESS;
}

/** What `read` gives, or `otherwise` when nothing is at the path it reads. Any other failure goes up. */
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

/** Whether something is at the path. A path that cannot be looked at fails, and is not taken for one that is not there. */
export function isThere(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}
