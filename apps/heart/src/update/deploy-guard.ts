import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Boots allowed for a new version before the guard rolls it back. */
export const MAX_BOOT_ATTEMPTS = 3;

/**
 * Runs first at boot, before the heart is built: after a self-update (deploy.json), each boot that does not become
 * healthy counts as an attempt; after MAX_BOOT_ATTEMPTS the checkout goes back to the previous commit and the
 * process exits so launchd starts the old version. Uses only node built-ins and git, so a broken heart cannot
 * break it. Returns true when the caller must exit.
 */
export function deployGuard(home: string, repoDir: string, log: (msg: string) => void): boolean {
  const file = join(home, "deploy.json");
  if (!existsSync(file)) return false;
  let record: { from: string; to: string; attempts: number; rolledBack?: boolean };
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (record.rolledBack) return false;
  record.attempts += 1;
  if (record.attempts <= MAX_BOOT_ATTEMPTS) {
    writeFileSync(file, JSON.stringify(record, null, 2));
    return false;
  }
  log(
    `BOROS ${record.to.slice(0, 7)} did not stay up after ${MAX_BOOT_ATTEMPTS} boots: rolling back to ${record.from.slice(0, 7)}`,
  );
  try {
    execFileSync("git", ["reset", "--hard", record.from], { cwd: repoDir, stdio: "pipe" });
    execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: repoDir, stdio: "pipe" });
  } catch (e) {
    log(`rollback failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  writeFileSync(file, JSON.stringify({ ...record, rolledBack: true }, null, 2));
  return true;
}
