import { homedir, platform } from "node:os";
import { HEART_LABEL, plistPath } from "../cli/install";
import type { LaunchdService } from "./service";

/** The heart's launchd agent on this Mac, or null where there is none (not macOS). */
export function heartService(): LaunchdService | null {
  if (platform() !== "darwin") return null;
  return { label: HEART_LABEL, plist: plistPath(homedir()), domain: `gui/${process.getuid?.() ?? 0}` };
}
