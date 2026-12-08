import { execFileSync } from "node:child_process";

/** Escapes a string for an AppleScript string literal. */
function appleString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Shows a macOS notification with a sound. Used when the heart cannot reach its push service (its keys live in the
 * state folder it could not open). Synchronous, so it is shown before the process exits. Returns the error, if any.
 */
export function notifyMac(title: string, body: string): Error | null {
  try {
    execFileSync(
      "/usr/bin/osascript",
      ["-e", `display notification ${appleString(body)} with title ${appleString(title)} sound name "Basso"`],
      { stdio: "pipe", timeout: 5000 },
    );
    return null;
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}
