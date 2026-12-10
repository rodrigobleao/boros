import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { isMountPoint, resolveHome, volumeOf } from "./home";

/** How often the boot step checks again for a missing volume. */
export const VOLUME_RETRY_MS = 10_000;

/** A folder boros needs (the data or the projects folder) and the volume that must be mounted for it. */
export interface MissingVolume {
  /** The volume (`/Volumes/<name>`). */
  volume: string;
  /** The folder that lives on it, as configured. */
  path: string;
}

export interface MountProbe {
  /** Where macOS mounts volumes. Tests point it to a temporary folder. */
  volumes?: string;
  /** Whether a folder is the root of a mounted file system (the fake mount probe of tests). */
  isMountPoint?: (dir: string) => boolean;
}

/**
 * The volumes that hold one of `folders` and are not mounted, one entry per volume (the first folder on it).
 * Reads only: never creates a folder.
 */
export function missingVolumes(folders: string[], probe: MountProbe = {}): MissingVolume[] {
  const mounted = probe.isMountPoint ?? isMountPoint;
  const out: MissingVolume[] = [];
  for (const path of folders) {
    const volume = volumeOf(resolveHome(path), probe.volumes);
    if (volume && !mounted(volume) && !out.some((m) => m.volume === volume)) out.push({ volume, path });
  }
  return out;
}

const waitStatusSchema = z.object({
  volume: z.string().min(1),
  path: z.string().min(1),
  since: z.string().min(1),
  pid: z.number().int().optional(),
});

/** What the boot step writes while it waits for a volume, so `boros status` can say so. */
export type WaitStatus = z.infer<typeof waitStatusSchema>;

/** The wait-status file: local, outside the data folder and its volume. */
export function waitStatusFile(userHome: string = homedir()): string {
  return join(userHome, "Library/Application Support/boros/volume-wait.json");
}

/** The wait status in `file`; null when there is none or it is unreadable. */
export function readWaitStatus(file: string): WaitStatus | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const parsed = waitStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function writeWaitStatus(file: string, status: WaitStatus): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface WaitForVolumesDeps extends MountProbe {
  log: { info: (msg: string) => void; error: (msg: string) => void };
  /** Shows a macOS notification. */
  notify: (title: string, body: string) => void;
  /** The wait-status file (waitStatusFile()). */
  statusFile: string;
  /** Waits `ms` milliseconds (tests resolve at once). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** Stops waiting when it returns true (a signal while waiting). */
  stopped?: () => boolean;
}

/** How a wait ended: the volumes are there (`waited` tells whether any was missing), or it was stopped. */
export type WaitResult = { ok: true; waited: boolean } | { ok: false };

/**
 * Waits until every volume that holds one of `folders` is mounted. Returns at once when none is missing (local
 * folders). Otherwise logs the wait, shows one notification naming the missing volume, writes the wait-status file
 * and checks again every VOLUME_RETRY_MS; the file is removed when the wait ends. Never creates a folder of boros.
 */
export async function waitForVolumes(folders: string[], deps: WaitForVolumesDeps): Promise<WaitResult> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let missing = missingVolumes(folders, deps);
  if (missing.length === 0) {
    // A wait-status file left by a boot step that was killed while waiting is stale now.
    rmSync(deps.statusFile, { force: true });
    return { ok: true, waited: false };
  }
  const since = now().toISOString();
  let current = "";
  let notified = false;
  try {
    while (missing.length > 0) {
      if (deps.stopped?.()) return { ok: false };
      const first = missing[0] as MissingVolume;
      const names = missing.map((m) => `${m.volume} (for ${m.path})`).join(", ");
      if (names !== current) {
        current = names;
        deps.log.info(
          `boros is waiting for ${names} to be mounted; checking every ${VOLUME_RETRY_MS / 1000} s`,
        );
        try {
          writeWaitStatus(deps.statusFile, {
            volume: first.volume,
            path: first.path,
            since,
            pid: process.pid,
          });
        } catch (e) {
          deps.log.error(`could not write the wait status ${deps.statusFile}: ${String(e)}`);
        }
      }
      if (!notified) {
        notified = true;
        deps.notify(
          "boros is waiting for its volume",
          `${first.volume} is not mounted: boros starts by itself when it is (${first.path}).`,
        );
      }
      await sleep(VOLUME_RETRY_MS);
      if (deps.stopped?.()) return { ok: false };
      missing = missingVolumes(folders, deps);
    }
    deps.log.info("the volumes boros needs are mounted: starting the heart");
    return { ok: true, waited: true };
  } finally {
    rmSync(deps.statusFile, { force: true });
  }
}

/** The line `boros status` prints while the boot step waits for a volume. */
export function waitingMessage(status: WaitStatus, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(status.since).getTime()) / 60_000));
  const ago =
    minutes < 1
      ? "less than a minute ago"
      : minutes < 120
        ? `${minutes} min ago`
        : `${Math.floor(minutes / 60)} h ago`;
  return `boros is waiting for the volume ${status.volume} to be mounted (for ${status.path}), since ${status.since} (${ago}). It starts by itself once the volume is mounted.`;
}
