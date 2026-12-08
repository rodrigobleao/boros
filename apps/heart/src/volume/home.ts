import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

/** The file that names the state folder, so the heart can tell its own state from an empty or foreign folder. */
export const IDENTITY_FILE = ".boros-home.json";

const identitySchema = z.object({ id: z.string().min(1), createdAt: z.string().default("") });

export type HomeIdentity = z.infer<typeof identitySchema>;

export type HomeProblem = "missing" | "not-mounted" | "read-only" | "no-identity" | "wrong-identity";

export type HomeCheck =
  | { ok: true; home: string; real: string; volume: string | null; identity: HomeIdentity | null }
  | { ok: false; home: string; real: string; volume: string | null; problem: HomeProblem; detail: string };

export interface HomeCheckOptions {
  /** The identity the state folder must carry (BOROS_HOME_ID, written by `boros install`). */
  expectedId?: string;
  /** Where macOS mounts volumes. Tests point it to a temporary folder. */
  volumes?: string;
  /** Whether a folder is the root of a mounted file system. */
  isMountPoint?: (dir: string) => boolean;
}

export function identityPath(home: string): string {
  return join(home, IDENTITY_FILE);
}

/** The identity of a state folder; null when it has none or the file is unreadable. */
export function readIdentity(home: string): HomeIdentity | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(identityPath(home), "utf8"));
  } catch {
    return null;
  }
  const parsed = identitySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Gives a state folder its identity; keeps the existing one. */
export function ensureIdentity(home: string, now: () => Date = () => new Date()): HomeIdentity {
  const existing = readIdentity(home);
  if (existing) return existing;
  const identity = { id: randomUUID(), createdAt: now().toISOString() };
  writeFileSync(identityPath(home), `${JSON.stringify(identity, null, 2)}\n`);
  return identity;
}

/**
 * The real location of `home`, also when it is a symlink to a volume that is not mounted (realpath fails then):
 * the link's target is returned, so callers can tell which volume is missing.
 */
export function resolveHome(home: string): string {
  try {
    return realpathSync(home);
  } catch {
    try {
      if (lstatSync(home).isSymbolicLink()) return realAncestor(resolve(dirname(home), readlinkSync(home)));
    } catch {
      // Neither the folder nor a link exists: resolve what exists of its path.
    }
    return realAncestor(resolve(home));
  }
}

/** `path` with its nearest existing ancestor resolved to its real location. */
function realAncestor(path: string): string {
  for (let p = path; ; p = dirname(p)) {
    try {
      return join(realpathSync(p), relative(p, path));
    } catch {
      if (dirname(p) === p) return path;
    }
  }
}

/** The volume (`/Volumes/<name>`) that holds `path`, or null when it lives on the system disk. */
export function volumeOf(path: string, volumes = "/Volumes"): string | null {
  const root = resolveHome(volumes);
  const rel = relative(root, resolve(path));
  if (rel === "" || rel.startsWith("..") || rel.startsWith(sep)) return null;
  return join(root, rel.split(sep)[0] as string);
}

/** A folder is a mount point when it lives on another device than its parent. */
export function isMountPoint(dir: string): boolean {
  try {
    return statSync(dir).dev !== statSync(dirname(dir)).dev;
  } catch {
    return false;
  }
}

/**
 * Checks that `home` is the heart's state folder: it exists, its volume is mounted (never a stray folder left
 * under /Volumes), it is writable and it carries the expected identity file. Never creates anything.
 */
export function checkHome(home: string, opts: HomeCheckOptions = {}): HomeCheck {
  const real = resolveHome(home);
  const volume = volumeOf(real, opts.volumes);
  const bad = (problem: HomeProblem, detail: string): HomeCheck => ({
    ok: false,
    home,
    real,
    volume,
    problem,
    detail,
  });
  if (volume && !(opts.isMountPoint ?? isMountPoint)(volume))
    return bad("not-mounted", `the volume ${volume} that holds ${real} is not mounted`);
  if (!existsSync(real) || !statSync(real).isDirectory())
    return bad("missing", `the state folder ${real} does not exist`);
  try {
    accessSync(real, constants.W_OK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "";
    return bad("read-only", `the state folder ${real} is not writable (${code || String(e)})`);
  }
  const identity = readIdentity(real);
  if (!identity) {
    if (opts.expectedId)
      return bad(
        "no-identity",
        `${identityPath(real)} is missing: this is not the state folder of this boros`,
      );
    return { ok: true, home, real, volume, identity: null };
  }
  if (opts.expectedId && identity.id !== opts.expectedId)
    return bad(
      "wrong-identity",
      `${identityPath(real)} names state ${identity.id}, but this boros expects ${opts.expectedId}`,
    );
  return { ok: true, home, real, volume, identity };
}
