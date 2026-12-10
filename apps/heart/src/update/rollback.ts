import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Where a failed release rolls back to (HEART-110, ADR 0061). Imported by the deploy guard, so it uses only node
 * built-ins and git: a broken heart must not break it.
 */

/** Release tags that were refused or rolled back (same file as release-checkout.ts). */
const BLOCKED_FILE = "release-blocked.json";
/** Release tags that had a boot that did not become healthy: never promoted to stable. */
export const RELEASE_HEALTH_FILE = "release-health.json";
/** A rollback that found no release the database allows: the heart stays on the failing one and says so. */
export const RELEASE_HELD_FILE = "release-held.json";
/** The kv key of the newest breaking migration applied to the database (see Db.migrate). */
export const SCHEMA_FLOOR_KEY = "schema.floor";
/** Where the migration files live in a checkout. */
export const MIGRATIONS_DIR = "apps/heart/src/db/migrations";

interface Tagged {
  tag: string;
  v: [number, number, number];
}

function parse(tag: string): Tagged | null {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  return m ? { tag: tag.trim(), v: [Number(m[1]), Number(m[2]), Number(m[3])] } : null;
}

function compare(a: Tagged, b: Tagged): number {
  return a.v[0] - b.v[0] || a.v[1] - b.v[1] || a.v[2] - b.v[2];
}

function readList(file: string): string[] {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

/** The tags whose boot failed at least once (the deploy guard records them). */
export function failedBoots(home: string): string[] {
  const file = join(home, RELEASE_HEALTH_FILE);
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const list = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "failedBoots") : null;
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function recordFailedBoot(home: string, tag: string): void {
  const boots = failedBoots(home);
  if (boots.includes(tag)) return;
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, RELEASE_HEALTH_FILE), JSON.stringify({ failedBoots: [...boots, tag] }, null, 2));
}

/** The newest breaking migration applied to the database, or null when none was (or it cannot be read). */
export function schemaFloor(dbFile: string): number | null {
  if (!existsSync(dbFile)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(SCHEMA_FLOOR_KEY) as
      | { value: string }
      | undefined;
    const n = Number(row?.value);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** The file name prefix of migration `version` (`0021-`). */
export function migrationPrefix(version: number): string {
  return `${String(version).padStart(4, "0")}-`;
}

export type RollbackTarget =
  /** Check out `ref` (a release tag or the commit that ran before). */
  | { ref: string; why: string }
  /** No release the database allows: stay on the failing one. */
  | { held: string };

export interface RollbackInput {
  repoDir: string;
  home: string;
  /** The release that failed. */
  failing: string;
  /** The commit that ran before it. */
  from: string;
  /** The heart's database, read for its schema floor. */
  dbFile: string;
}

/**
 * Where a failed release goes back to:
 * - normally the commit that ran before it;
 * - after two consecutive failing dailies (the release before the failing one failed too), the newest stable release;
 * - never a release older than the database's schema floor (the newest breaking migration applied): then the newest
 *   older release that has it, and with none, the heart stays on the failing release.
 */
export function rollbackTarget(o: RollbackInput): RollbackTarget {
  const git = (...args: string[]): string | null => {
    try {
      return execFileSync("git", args, { cwd: o.repoDir, stdio: "pipe" }).toString().trim();
    } catch {
      return null;
    }
  };
  const failing = parse(o.failing);
  const blocked = new Set([...readList(join(o.home, BLOCKED_FILE)), o.failing]);
  const tags = (git("tag", "--list", "v*") ?? "")
    .split("\n")
    .map(parse)
    .filter((t): t is Tagged => t !== null)
    .sort((a, b) => compare(b, a));
  const older = failing ? tags.filter((t) => compare(t, failing) < 0) : [];
  const floor = schemaFloor(o.dbFile);
  const allows = (ref: string): boolean => {
    if (floor === null) return true;
    const files = git("ls-tree", "--name-only", ref, `${MIGRATIONS_DIR}/`);
    const prefix = migrationPrefix(floor);
    return (files ?? "").split("\n").some((f) => f.split("/").pop()?.startsWith(prefix) === true);
  };

  const candidates: Array<{ ref: string; why: string }> = [];
  const previous = older[0];
  const daily = (t: Tagged) => t.v[2] > 0;
  if (failing && daily(failing) && previous && daily(previous) && blocked.has(previous.tag)) {
    const stable = older.find((t) => !daily(t) && !blocked.has(t.tag));
    if (stable)
      candidates.push({
        ref: stable.tag,
        why: `${previous.tag} failed too: back to the stable ${stable.tag}`,
      });
  }
  candidates.push({ ref: o.from, why: `back to ${o.from.slice(0, 7)}, which ran before` });
  for (const t of older) if (!blocked.has(t.tag)) candidates.push({ ref: t.tag, why: `back to ${t.tag}` });
  for (const c of candidates) if (allows(c.ref)) return c;
  return {
    held: `no older release has migration ${floor} that ${o.failing} applied to the database, so boros stays on ${o.failing}`,
  };
}

/** The guard held the heart on a failing release: the heart reads this once it runs and tells the user. */
export function writeHeld(home: string, tag: string, why: string): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, RELEASE_HELD_FILE),
    JSON.stringify({ tag, why, at: new Date().toISOString() }, null, 2),
  );
}

/** The held rollback the guard left, once: it is removed as it is read. */
export function takeHeld(home: string): { tag: string; why: string } | null {
  const file = join(home, RELEASE_HELD_FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const tag = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "tag") : null;
    const why = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "why") : null;
    return typeof tag === "string" && typeof why === "string" ? { tag, why } : null;
  } catch {
    return null;
  } finally {
    rmSync(file, { force: true });
  }
}
