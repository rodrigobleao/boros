import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkHome, ensureIdentity, type HomeCheckOptions, type HomeProblem } from "./volume/home";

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
