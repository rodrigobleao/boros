import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logMove, moveLogPath } from "./move-log";
import { recordFailedBoot, rollbackTarget, writeHeld } from "./rollback";
import { type LaunchdService, relaunchDetached, restorePlist } from "./service";

/**
 * How boros installs a checkout's dependencies, with no terminal: when pnpm must recreate node_modules (another pnpm
 * or settings than the last install), it asks for a confirmation it cannot get without a TTY and aborts, unless told
 * not to ask. Defined here because the guard must not import the updater.
 */
export const PNPM_INSTALL_ARGS: readonly string[] = [
  "install",
  "--frozen-lockfile",
  "--config.confirm-modules-purge=false",
];

/** Boots allowed for a new version before the guard rolls it back. */
export const MAX_BOOT_ATTEMPTS = 3;

/** The record of deploy.json the guard reads (see DeployRecord in updater.ts, which it must not import). */
interface GuardRecord {
  from: string;
  to: string;
  attempts: number;
  rolledBack?: boolean;
  channel?: "main" | "release" | "migration";
  toTag?: string;
  service?: LaunchdService & { backup: string };
}

export interface GuardOptions {
  /** Restarts the heart's agent from its restored plist after an undone migration. Tests replace it. */
  relaunch?: (service: LaunchdService) => void;
  /**
   * Installs dependencies of the release rolled back to, and builds its UI unless it is the release that ran before
   * (`previous`), whose build the update kept. Tests replace it.
   */
  prepare?: (repoDir: string, home: string, previous: boolean) => void;
}

/**
 * Runs first at boot, before the heart is built: after a self-update (deploy.json), each boot that does not become
 * healthy counts as an attempt; after MAX_BOOT_ATTEMPTS it goes back to what ran before and the process exits so
 * launchd starts the old version:
 * - along main, the checkout goes back to the previous commit;
 * - in the release checkout, it goes back to the previous release, and the failed tag is blocked for good; after two
 *   consecutive failing dailies it goes back to the newest stable release, never to one older than the database's
 *   schema floor (HEART-110): with none allowed it stays on the failing release, and the heart says so;
 * - after the move from main to the release checkout, the agent's previous plist comes back and the tag is blocked.
 * Uses only node built-ins and git, so a broken heart cannot break it. Returns true when the caller must exit.
 */
export function deployGuard(
  home: string,
  repoDir: string,
  log: (msg: string) => void,
  options: GuardOptions = {},
): boolean {
  const file = join(home, "deploy.json");
  if (!existsSync(file)) return false;
  let record: GuardRecord;
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (record.rolledBack) return false;
  record.attempts += 1;
  if (record.channel === "migration") {
    const boot = record.attempts === 1 ? "first boot" : `boot ${record.attempts}`;
    logMove(home, `${boot} after the move to ${record.toTag}, from ${repoDir}`);
  }
  // A boot after the first one means an earlier boot of this release did not become healthy: it is never promoted.
  if (record.attempts >= 2 && record.toTag) recordFailedBoot(home, record.toTag);
  if (record.attempts <= MAX_BOOT_ATTEMPTS) {
    writeFileSync(file, JSON.stringify(record, null, 2));
    return false;
  }
  const toName = record.toTag ?? record.to.slice(0, 7);
  const target =
    record.channel === "release" && record.toTag
      ? rollbackTarget({
          repoDir,
          home,
          failing: record.toTag,
          from: record.from,
          dbFile: join(home, "state.db"),
        })
      : { ref: record.from, why: `back to ${record.from.slice(0, 7)}` };
  if ("held" in target) {
    log(`boros ${toName} did not stay up after ${MAX_BOOT_ATTEMPTS} boots, but ${target.held}`);
    writeHeld(home, toName, target.held);
    rmSync(file, { force: true });
    return false;
  }
  log(`boros ${toName} did not stay up after ${MAX_BOOT_ATTEMPTS} boots: rolling back, ${target.why}`);
  if (record.toTag) blockTag(home, record.toTag, log);
  try {
    if (record.channel === "migration") undoMigration(record, home, log, options);
    else if (record.channel === "release") {
      execFileSync("git", ["checkout", "-q", "--detach", "--force", target.ref], {
        cwd: repoDir,
        stdio: "pipe",
      });
      // The UI build kept by the update is the one of the release that ran before; any other release builds its own.
      const previous = target.ref === record.from;
      if (previous) restoreUi(home, repoDir);
      (options.prepare ?? prepareCheckout)(repoDir, home, previous);
    } else {
      execFileSync("git", ["reset", "--hard", record.from], { cwd: repoDir, stdio: "pipe" });
      execFileSync("pnpm", [...PNPM_INSTALL_ARGS], { cwd: repoDir, stdio: "pipe" });
    }
  } catch (e) {
    log(`rollback failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  writeFileSync(file, JSON.stringify({ ...record, rolledBack: true }, null, 2));
  return true;
}

/** Same file and format as blockRelease (release-checkout.ts), with node built-ins only. */
function blockTag(home: string, tag: string, log: (msg: string) => void): void {
  const file = join(home, "release-blocked.json");
  let blocked: string[] = [];
  try {
    if (existsSync(file)) {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) blocked = parsed.filter((t): t is string => typeof t === "string");
    }
  } catch (e) {
    log(`could not read ${file}, starting it again: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (blocked.includes(tag)) return;
  mkdirSync(home, { recursive: true });
  writeFileSync(file, JSON.stringify([...blocked, tag], null, 2));
}

/** The heart's agent starts again from the checkout it ran from before the move to releases. */
function undoMigration(
  record: GuardRecord,
  home: string,
  log: (msg: string) => void,
  options: GuardOptions,
): void {
  const service = record.service;
  if (!service) {
    log("the move to the release checkout left no previous plist: the agent stays as it is");
    return;
  }
  if (!restorePlist(service.backup, service.plist)) {
    log(`no previous plist at ${service.backup}: the agent stays as it is`);
    return;
  }
  logMove(home, `plist switched back: ${service.plist} starts the heart from its previous checkout`);
  const relaunch =
    options.relaunch ?? ((s: LaunchdService) => relaunchDetached(s, { log: moveLogPath(home) }));
  relaunch(service);
}

/** The UI build the update replaced comes back with the previous tag (see uiBuilder in updater.ts). */
function restoreUi(home: string, repoDir: string): void {
  const previous = join(home, "ui-previous");
  if (!existsSync(previous)) return;
  const dist = join(repoDir, "apps/ui/dist");
  rmSync(dist, { recursive: true, force: true });
  renameSync(previous, dist);
}

/** Dependencies of the release rolled back to, and its UI when it is not the release that ran before. */
function prepareCheckout(repoDir: string, _home: string, previous: boolean): void {
  execFileSync("pnpm", [...PNPM_INSTALL_ARGS], { cwd: repoDir, stdio: "pipe" });
  if (!previous)
    execFileSync("pnpm", ["--filter", "@boros/ui", "exec", "vite", "build", "--emptyOutDir"], {
      cwd: repoDir,
      stdio: "pipe",
    });
}
