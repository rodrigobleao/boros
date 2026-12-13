import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DoctorResult } from "@boros/shared";
import { configFile } from "../config/config";
import { dataDir, expandHome, type HomeSource } from "../paths";
import { freeDiskGbAt } from "../scheduler/environment";
import { checkHome, type HomeCheckOptions, resolveHome } from "../volume/home";
import { heartLogsIn, plistEnv } from "./install";
import type { IsolatedRuntime, IsolationResult } from "./isolation";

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

/**
 * The data folder of the installed heart: its plist's BOROS_HOME (an older install), else its config file's, else
 * the default. Null when no heart is installed.
 */
export function installedHeartHome(
  env: NodeJS.ProcessEnv,
  heartPlistPath: string,
): { home: string; source: HomeSource } | null {
  if (!existsSync(heartPlistPath)) return null;
  const plist = readFileSync(heartPlistPath, "utf8");
  // The heart sees its plist's variables, never this shell's.
  const config = plistEnv(plist, "BOROS_CONFIG") ?? configFile(env);
  return dataDir({ BOROS_CONFIG: config }, plistEnv(plist, "BOROS_HOME") ?? undefined);
}

/**
 * Why the BOROS_HOME of this environment cannot control the heart: its folder is missing, or the installed heart
 * uses another one. Null when it is unset or is the heart's folder (a missing one is then a volume to wait for).
 */
export function homeProblem(env: NodeJS.ProcessEnv, heartPlistPath: string): string | null {
  const set = env.BOROS_HOME;
  if (set === undefined) return null;
  const folder = expandHome(set);
  const heart = installedHeartHome(env, heartPlistPath);
  if (heart && resolveHome(heart.home) === resolveHome(folder)) return null;
  const missing = !existsSync(folder);
  if (!heart)
    return missing
      ? `BOROS_HOME=${set} does not exist and no heart is installed: unset BOROS_HOME, then run the command again`
      : null;
  const what = missing ? "does not exist" : "is not the installed heart's data folder";
  return `BOROS_HOME=${set} ${what}: the installed heart uses ${heart.home}. Unset BOROS_HOME (or set it to that folder), then run the command again`;
}

/**
 * Where launchd writes the heart's output: the StandardOutPath and StandardErrorPath of its installed plist (an
 * older install may use ~/Library/Logs/boros-heart.log), else what `boros install` writes (~/Library/Logs/boros).
 */
export function heartLogFiles(heartPlistPath: string): { out: string; err: string } {
  const defaults = join(heartLogsIn(dirname(dirname(dirname(heartPlistPath)))), "heart");
  const xml = existsSync(heartPlistPath) ? readFileSync(heartPlistPath, "utf8") : "";
  return {
    out: plistEnv(xml, "StandardOutPath") ?? `${defaults}.log`,
    err: plistEnv(xml, "StandardErrorPath") ?? `${defaults}.err.log`,
  };
}

/** The heart's log files in one line, for doctor and for errors that send the user to them. */
export function heartLogsText(heartPlistPath: string): string {
  const logs = heartLogFiles(heartPlistPath);
  return `${logs.out} and ${logs.err}`;
}

/** Doctor's check of BOROS_HOME against the installed heart (a failure when they disagree), and where its logs are. */
export function homeChecks(env: NodeJS.ProcessEnv, heartPlistPath: string): DoctorCheck[] {
  const problem = homeProblem(env, heartPlistPath);
  const logs: DoctorCheck = { status: "ok", text: `heart logs: ${heartLogsText(heartPlistPath)}` };
  return problem ? [{ status: "fail", text: problem }, logs] : [logs];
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

/** What run_doctor (HEART-157) runs: doctor's checks of the heart's machine, and each runtime's isolation test. */
export interface HeartDoctorDeps {
  /** Doctor's checks that need no agent: BOROS_HOME, the state volume, the replica, the settings. */
  checks: () => DoctorCheck[];
  /** The runtimes whose sandbox the isolation test proves: Claude, and Codex and ACP when enabled. */
  runtimes: IsolatedRuntime[];
  isolation: (runtime: IsolatedRuntime) => Promise<IsolationResult>;
}

/**
 * `boros doctor --isolation` for a head (HEART-157): every finding as data. A check that throws, or an isolation test
 * that cannot run, is a failed finding with its reason, never a thrown error: the head gets the whole report.
 */
export async function heartDoctor(d: HeartDoctorDeps): Promise<DoctorResult> {
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  let checks: DoctorCheck[];
  try {
    checks = d.checks();
  } catch (e) {
    checks = [{ status: "fail", text: `doctor's checks could not run: ${why(e)}` }];
  }
  const isolation: DoctorResult["isolation"] = [];
  for (const runtime of d.runtimes) {
    try {
      const r = await d.isolation(runtime);
      isolation.push({ runtime, passed: r.passed, reasons: r.reasons, log: r.log });
    } catch (e) {
      isolation.push({
        runtime,
        passed: false,
        reasons: [`the isolation test could not run: ${why(e)}`],
        log: "",
      });
    }
  }
  const problems =
    checks.filter((c) => c.status === "fail").length + isolation.filter((r) => !r.passed).length;
  return { checks, isolation, problems };
}
