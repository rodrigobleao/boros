import { HEALTH_CONTRACT_VERSION, HealthReport } from "@boros/shared";
import { execa } from "execa";
import type { Db } from "../db/database";
import { formatVersion, latestTag } from "../release/version";
import { maskSecrets } from "../transcripts/mask";

/**
 * The longest the write probe waits for a locked database. SQLite is synchronous here, so this also bounds how long
 * a health request can hold the heart.
 */
export const HEALTH_PROBE_TIMEOUT_MS = 1_000;

/** The booted build and the folder it runs from (`boros status`). */
export type Build = HealthReport["heart"] & { checkout?: string };

/**
 * What the heart runs: read it once at boot, because the checkout may move afterwards. The version is the release tag
 * of that commit (ADR 0042), without `v`; outside a release, `<latest tag>-dev+<short sha>` (HEART-110), the latest
 * tag being the newest release the commit contains (`0.0.0` before the first). Never the package version: every
 * package.json says 0.0.0.
 */
export async function readBuild(repo: string): Promise<Build> {
  const git = async (...args: string[]) => {
    const r = await execa("git", args, { cwd: repo, reject: false, timeout: 5_000 });
    return r.exitCode === 0 ? String(r.stdout).trim() : "";
  };
  const commit = (await git("rev-parse", "HEAD")) || null;
  if (!commit) return { version: "unknown", commit: null, checkout: repo };
  const release = newestRelease(await git("tag", "--points-at", "HEAD"));
  if (release) return { version: release, commit, checkout: repo };
  const latest = newestRelease(await git("tag", "--merged", "HEAD", "--list", "v*")) ?? "0.0.0";
  return { version: `${latest}-dev+${commit.slice(0, 7)}`, commit, checkout: repo };
}

/** The newest `vX.Y.Z` of git's tag list, without `v`; null when it has none. */
function newestRelease(tags: string): string | null {
  const newest = latestTag(tags.split("\n"));
  return newest ? formatVersion(newest.version) : null;
}

/** A real, committed write: it fails on a full disk, a read-only or locked file and a closed database. */
export function probeDatabase(db: Db): HealthReport["database"] {
  let usual: number | undefined;
  try {
    usual = db.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout;
    db.raw.exec(`PRAGMA busy_timeout = ${HEALTH_PROBE_TIMEOUT_MS}`);
    db.kvSet("health.probe", new Date().toISOString());
    return { writable: true, error: null };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { writable: false, error: maskSecrets(why).slice(0, 300) };
  } finally {
    // Unknown only when the database could not even be read: then nothing was changed.
    if (usual !== undefined) db.raw.exec(`PRAGMA busy_timeout = ${usual}`);
  }
}

export interface HealthSources {
  db: Db;
  build: Build;
  lastTickAt: Date | null;
  updating: boolean;
  /** When a draining update checkpoints running work (ms), or null. */
  drainDeadline: number | null;
  runningCards: number;
}

export function healthReport(s: HealthSources): HealthReport & { checkout?: string } {
  const report = HealthReport.parse({
    contract: HEALTH_CONTRACT_VERSION,
    heart: s.build,
    uptimeSeconds: Math.floor(process.uptime()),
    lastTickAt: s.lastTickAt?.toISOString() ?? null,
    database: probeDatabase(s.db),
    update: {
      state: s.updating ? "updating" : "idle",
      drainDeadline: s.drainDeadline === null ? null : new Date(s.drainDeadline).toISOString(),
    },
    runningCards: s.runningCards,
  });
  // Added beside the version 1 contract, whose readers ignore it.
  return { ...report, checkout: s.build.checkout };
}
