import { execFile } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { CommandOutcome } from "./launchctl";

/** The volume in the boot step's wait-status file, or null when the heart does not wait for one. */
export function waitingVolume(file: string): string | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const volume = (raw as { volume?: unknown }).volume;
    return typeof volume === "string" && volume.length > 0 ? volume : null;
  } catch {
    // No wait-status file: the heart is not waiting.
    return null;
  }
}

/** The launchd agent `boros install` writes for a data folder on a volume (dev.boros.volume). */
export function volumePlistFile(userHome: string = homedir()): string {
  return join(userHome, "Library/LaunchAgents/dev.boros.volume.plist");
}

/** Where macOS mounts volumes. */
const VOLUMES = "/Volumes";

/** `path` with its nearest existing ancestor resolved to its real location (a missing volume resolves nothing). */
function realAncestor(path: string): string {
  for (let p = resolve(path); ; p = dirname(p)) {
    try {
      return join(realpathSync(p), relative(p, resolve(path)));
    } catch {
      if (dirname(p) === p) return resolve(path);
    }
  }
}

/** The real location of `path`, also when it is a link to a volume that is not mounted (the link's target). */
function resolveLink(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      if (lstatSync(path).isSymbolicLink()) return realAncestor(resolve(dirname(path), readlinkSync(path)));
    } catch {
      // Neither the folder nor a link exists: resolve what exists of its path.
    }
    return realAncestor(path);
  }
}

/**
 * The volume (`/Volumes/<name>`) that holds `path`, or null when it lives on the system disk. The same rule as the
 * heart's volume/home.ts (the watchdog shares no code with the heart, ADR 0041).
 */
export function volumeOf(path: string, volumes = VOLUMES): string | null {
  const root = realAncestor(volumes);
  const rel = relative(root, resolveLink(path));
  if (rel === "" || rel.startsWith("..") || rel.startsWith(sep)) return null;
  return join(root, rel.split(sep)[0] ?? "");
}

/** A folder is a mount point when it lives on another device than its parent. Never creates anything. */
export function isMountPoint(dir: string): boolean {
  try {
    return statSync(dir).dev !== statSync(dirname(dir)).dev;
  } catch {
    return false;
  }
}

/** The value of `key` in a launchd plist's environment, or null. */
export function plistEnv(plistXml: string, key: string): string | null {
  const value = plistXml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  if (value === undefined) return null;
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * The disk image `boros install` found for `volume` (BOROS_VOLUME_IMAGE in the volume agent's plist), or null when
 * there is no plist, it names another volume or it knows no image.
 */
export function knownImage(plistFile: string, volume: string): string | null {
  let xml: string;
  try {
    xml = readFileSync(plistFile, "utf8");
  } catch {
    // No volume agent: boros was installed without a volume, or by hand.
    return null;
  }
  const mount = plistEnv(xml, "BOROS_VOLUME_MOUNT");
  if (mount !== null && realAncestor(mount) !== realAncestor(volume)) return null;
  return plistEnv(xml, "BOROS_VOLUME_IMAGE");
}

/** Runs a command; never throws for a non-zero exit. */
function run(file: string, args: string[]): Promise<CommandOutcome> {
  return new Promise((done) => {
    execFile(file, args, { timeout: 120_000 }, (error, stdout, stderr) => {
      const detail = `${String(stdout)}${String(stderr)}`.trim();
      done(error ? { ok: false, detail: detail || error.message } : { ok: true, detail });
    });
  });
}

/**
 * Mounts the data volume: attaches its known disk image, or, with none known, asks diskutil to mount the volume by
 * name (as the volume agent's mount-volume.sh does). Creates no folder.
 */
export function mountVolume(volume: string, image: string | null): Promise<CommandOutcome> {
  return image
    ? run("/usr/bin/hdiutil", ["attach", image])
    : run("/usr/sbin/diskutil", ["mount", basename(volume)]);
}

/** What the watchdog needs to watch the data folder's volume. */
export interface DataVolume {
  /** The data folder's volume when it is not mounted, else null (also when the data folder is on the system disk). */
  missing: () => string | null;
  /** The disk image known for `volume`, or null. */
  image: (volume: string) => string | null;
  /** Tries to mount `volume`. */
  mount: (volume: string, image: string | null) => Promise<CommandOutcome>;
}

/** The real data volume of `home` (the boros data folder). */
export function dataVolume(
  home: string,
  opts: { volumes?: string; isMountPoint?: (dir: string) => boolean; plistFile?: string } = {},
): DataVolume {
  const mounted = opts.isMountPoint ?? isMountPoint;
  return {
    missing: () => {
      const volume = volumeOf(home, opts.volumes);
      return volume && !mounted(volume) ? volume : null;
    },
    image: (volume) => knownImage(opts.plistFile ?? volumePlistFile(), volume),
    mount: mountVolume,
  };
}
