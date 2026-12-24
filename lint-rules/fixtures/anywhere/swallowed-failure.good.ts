import { readFileSync } from "node:fs";

type Read = { kind: "read"; text: string } | { kind: "absent" };

function isAbsent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function settings(path: string): Read {
  try {
    return { kind: "read", text: readFileSync(path, "utf8") };
  } catch (error) {
    if (isAbsent(error)) return { kind: "absent" };
    throw error;
  }
}

export function ended(stop: () => void): "already_ended" | "ended" {
  try {
    stop();
    return "ended";
  } catch {
    return "already_ended";
  }
}

export function stopUntilSwept(stop: () => void): void {
  try {
    stop();
  } catch {
    // A comment is no way out: the sweep refuses it, and the catch left empty is refused then.
  }
}
