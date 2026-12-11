import { readFileSync } from "node:fs";

/** The volume in the boot step's wait-status file, or null when the heart does not wait for one. */
export function waitingVolume(file: string): string | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const volume = (raw as { volume?: unknown }).volume;
    return typeof volume === "string" && volume.length > 0 ? volume : null;
  } catch {
    // No wait-status file: the heart is not waiting.
    return null;
  }
}
