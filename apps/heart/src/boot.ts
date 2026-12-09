import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import type { BorosPaths } from "./paths";
import { checkHome, ensureIdentity, type HomeCheckOptions, type HomeProblem } from "./volume/home";
import { notifyMac } from "./volume/notify";
import { type WaitForVolumesDeps, waitForVolumes, waitStatusFile } from "./volume/wait";

/** How long the same refusal stays quiet after it was notified (launchd restarts a refused heart often). */
export const REFUSAL_NOTIFY_EVERY_MS = 60 * 60 * 1000;

export interface BootGuardDeps extends HomeCheckOptions {
  log: { info: (msg: string) => void; error: (msg: string) => void };
  /** Tells the user; the push service is unreachable without the state folder. */
  notify: (title: string, body: string) => void;
  /** Remembers the last refusal notified, outside the state folder. */
  throttleFile?: string;
  now?: () => Date;
}

export type BootGuardResult =
  | { ok: true; adopted: boolean }
  | { ok: false; problem: HomeProblem; detail: string };

const HINTS: Record<HomeProblem, string> = {
  "not-mounted":
    "mount the volume (the dev.boros.volume agent retries by itself), the heart starts when it appears",
  missing: "mount the volume that holds it, or run `boros install` on a new machine",
  "read-only": "remount the volume read-write (Disk Utility, or diskutil mount) and check its permissions",
  "no-identity":
    "BOROS_HOME points at a folder that is not this boros's state: check the volume, or run `boros install`",
  "wrong-identity":
    "another boros's state is mounted at BOROS_HOME: mount the right volume, or run `boros install`",
};

/**
 * Runs first at boot, before anything writes to the state folder: the heart only starts on its own state. When the
 * folder is missing, read-only, on an unmounted volume or carries another identity, it logs and notifies (once an
 * hour for the same problem) and returns ok: false, so the caller exits instead of creating empty state elsewhere.
 * A state folder from before identity files (it holds state.db) is given one.
 */
export function bootGuard(home: string, deps: BootGuardDeps): BootGuardResult {
  const now = deps.now ?? (() => new Date());
  const throttleFile = deps.throttleFile ?? join(tmpdir(), "boros-boot-guard.json");
  const r = checkHome(home, deps);
  if (r.ok) {
    let adopted = false;
    if (!r.identity) {
      if (!existsSync(join(r.real, "state.db")))
        return refuse("no-identity", `${r.real} holds no boros state (no identity file, no state.db)`);
      const identity = ensureIdentity(r.real, now);
      deps.log.info(`state folder ${r.real} adopted as boros state ${identity.id}`);
      adopted = true;
    }
    rmSync(throttleFile, { force: true });
    return { ok: true, adopted };
  }
  return refuse(r.problem, r.detail);

  function refuse(problem: HomeProblem, detail: string): BootGuardResult {
    const message = `boros will not start: ${detail}. ${HINTS[problem]}.`;
    deps.log.error(message);
    if (shouldNotify(throttleFile, problem, now())) {
      deps.notify("boros heart is stopped", message);
      try {
        writeFileSync(throttleFile, JSON.stringify({ problem, at: now().toISOString() }));
      } catch (e) {
        deps.log.error(`could not record the boot refusal in ${throttleFile}: ${String(e)}`);
      }
    }
    return { ok: false, problem, detail };
  }
}

function shouldNotify(file: string, problem: HomeProblem, now: Date): boolean {
  try {
    const last: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!last || typeof last !== "object") return true;
    const { problem: was, at } = last as { problem?: unknown; at?: unknown };
    if (was !== problem || typeof at !== "string") return true;
    const since = now.getTime() - new Date(at).getTime();
    return !(since >= 0 && since < REFUSAL_NOTIFY_EVERY_MS);
  } catch {
    return true;
  }
}

export interface BootDeps extends Omit<WaitForVolumesDeps, "statusFile"> {
  /** The wait-status file; waitStatusFile() by default. */
  statusFile?: string;
  /** Starts the heart (startHeart); called once every volume it needs is mounted. */
  start: () => Promise<unknown>;
}

/**
 * The boot step, the launchd agent's entry point: when the data or the projects folder lies on a volume that is not
 * mounted, it waits for the volume (creating nothing, opening nothing) and then starts the heart in the same
 * process, so mounting the volume needs no restart of the service. On the local disk it starts the heart at once.
 */
export async function boot(paths: Pick<BorosPaths, "home" | "devRoot">, deps: BootDeps): Promise<boolean> {
  const waited = await waitForVolumes([paths.home, paths.devRoot], {
    ...deps,
    statusFile: deps.statusFile ?? waitStatusFile(),
  });
  if (!waited.ok) return false;
  await deps.start();
  return true;
}

async function bootMain(): Promise<void> {
  const log = pino({ name: "boot" });
  let paths: BorosPaths;
  try {
    const { borosPaths } = await import("./paths");
    paths = borosPaths();
  } catch (e) {
    log.error(`boros will not start: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  let stopped = false;
  let wake: (() => void) | null = null;
  const onSignal = () => {
    stopped = true;
    wake?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const started = await boot(paths, {
    log: { info: (m) => log.info(m), error: (m) => log.error(m) },
    notify: (title, body) => {
      const e = notifyMac(title, body);
      if (e) log.error(`could not show the macOS notification: ${e.message}`);
    },
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
    stopped: () => stopped,
    start: async () => {
      // The heart installs its own handlers for a clean stop.
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      const { startHeart } = await import("./main");
      await startHeart();
    },
  });
  if (!started) {
    log.info("stopped while waiting for the volume");
    process.exit(0);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void bootMain();
}
