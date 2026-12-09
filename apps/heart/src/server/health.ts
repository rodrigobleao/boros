import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HEALTH_CONTRACT_VERSION, HealthReport } from "@boros/shared";
import { execa } from "execa";
import { z } from "zod";
import type { Db } from "../db/database";
import { maskSecrets } from "../transcripts/mask";

/**
 * The longest the write probe waits for a locked database. SQLite is synchronous here, so this also bounds how long
 * a health request can hold the heart.
 */
export const HEALTH_PROBE_TIMEOUT_MS = 1_000;

export type Build = HealthReport["heart"];

/**
 * What the heart runs: read it once at boot, because the checkout may move afterwards. The version is the release tag
 * of that commit (ADR 0042), else the package version.
 */
export async function readBuild(repo: string): Promise<Build> {
  const git = async (...args: string[]) => {
    const r = await execa("git", args, { cwd: repo, reject: false, timeout: 5_000 });
    return r.exitCode === 0 ? String(r.stdout).trim() : "";
  };
  const commit = (await git("rev-parse", "HEAD")) || null;
  const tags = await git("tag", "--points-at", "HEAD", "--sort=-v:refname");
  const release = tags.split("\n").find((t) => /^v\d+\.\d+\.\d+$/.test(t));
  return { version: release?.slice(1) ?? (await packageVersion(repo)), commit };
}

async function packageVersion(repo: string): Promise<string> {
  try {
    const manifest = JSON.parse(await readFile(join(repo, "package.json"), "utf8"));
    return z.object({ version: z.string().min(1) }).parse(manifest).version;
  } catch {
    // The report says so: an unreadable manifest must not make the heart look down.
    return "unknown";
  }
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

export function healthReport(s: HealthSources): HealthReport {
  return HealthReport.parse({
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
}
