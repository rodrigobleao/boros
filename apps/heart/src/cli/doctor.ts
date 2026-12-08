import { existsSync, readFileSync } from "node:fs";
import { freeDiskGbAt } from "../scheduler/environment";
import { checkHome, type HomeCheckOptions } from "../volume/home";
import { plistEnv } from "./install";

export type DoctorCheck = { status: "ok" | "warn" | "fail"; text: string };

/** Below this free space on the state volume, doctor fails; below WARN_FREE_GB it warns. */
export const MIN_FREE_GB = 2;
export const WARN_FREE_GB = 10;

export interface StateVolumeOptions extends HomeCheckOptions {
  /** Free space in GB at a path; null when unreadable. */
  freeGb?: (path: string) => number | null;
}

/** The identity the installed heart expects: BOROS_HOME_ID from the environment, else from its launchd plist. */
export function expectedHomeId(env: NodeJS.ProcessEnv, heartPlistPath: string): string | undefined {
  if (env.BOROS_HOME_ID) return env.BOROS_HOME_ID;
  if (!existsSync(heartPlistPath)) return undefined;
  return plistEnv(readFileSync(heartPlistPath, "utf8"), "BOROS_HOME_ID") ?? undefined;
}

/** Doctor's checks of the state folder: its volume mounted and writable, its identity file, and its free space. */
export function stateVolumeChecks(home: string, opts: StateVolumeOptions = {}): DoctorCheck[] {
  const r = checkHome(home, opts);
  if (!r.ok) {
    const hint =
      r.problem === "not-mounted" || r.problem === "missing"
        ? "mount the volume (the dev.boros.volume agent retries by itself) or run `boros install`"
        : r.problem === "read-only"
          ? "remount the volume read-write"
          : "mount the right volume, or run `boros install` to pin this one";
    return [{ status: "fail", text: `state volume: ${r.detail}: ${hint}` }];
  }
  const checks: DoctorCheck[] = [
    {
      status: "ok",
      text: `state folder ${r.real}${r.volume ? ` on the mounted volume ${r.volume}` : ""}, writable`,
    },
  ];
  if (!r.identity)
    checks.push({
      status: "warn",
      text: "state folder has no identity file: the heart adds one at boot, `boros install` pins it",
    });
  else if (!opts.expectedId)
    checks.push({
      status: "warn",
      text: `identity file ${r.identity.id}, but the heart is not pinned to it: run \`boros install\``,
    });
  else checks.push({ status: "ok", text: `identity file ${r.identity.id} matches the installed heart` });

  const free = (opts.freeGb ?? freeDiskGbAt)(r.real);
  if (free === null) checks.push({ status: "warn", text: `free space on ${r.real} could not be read` });
  else {
    const text = `${free.toFixed(1)} GB free on the state volume`;
    checks.push({
      status: free < MIN_FREE_GB ? "fail" : free < WARN_FREE_GB ? "warn" : "ok",
      text: free < WARN_FREE_GB ? `only ${text}: free space or lower disk.budgetGb` : text,
    });
  }
  return checks;
}
