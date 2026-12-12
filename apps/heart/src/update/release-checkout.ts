import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Git } from "../git";
import { compareVersions, latestTag, parseTag } from "../release/version";

/** Release tags that were refused or rolled back: never checked out again (ADR 0042). In the state folder. */
export const RELEASE_BLOCKED_FILE = "release-blocked.json";
/** Held while a release checkout is prepared, so `boros install` and the heart never prepare it at once. */
export const RELEASE_LOCK = "release.lock";
/**
 * The checkout where a heart on the release checkout installs and proves a newer release before it touches its own
 * (HEART-159): a release that does not install or load never changes the code the heart runs from. In the state folder.
 */
export const RELEASE_STAGING_DIR = "release-next";
/** A lock older than this was left by a process that died: it is taken over. */
const STALE_LOCK_MS = 30 * 60_000;

/** The tags that must never run again. A missing or unreadable file blocks nothing. */
export function blockedReleases(home: string): string[] {
  const file = join(home, RELEASE_BLOCKED_FILE);
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function blockRelease(home: string, tag: string): void {
  const blocked = blockedReleases(home);
  if (blocked.includes(tag)) return;
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, RELEASE_BLOCKED_FILE), JSON.stringify([...blocked, tag], null, 2));
}

/** The newest `vX.Y.Z` tag in semver order that is not blocked, or null when there is none. */
export function newestRelease(tags: string[], blocked: string[]): string | null {
  return latestTag(tags.filter((t) => !blocked.includes(t)))?.tag ?? null;
}

/** Whether release tag `a` is newer than `b` (any release is newer than none). */
export function isNewer(a: string, b: string | null): boolean {
  const va = parseTag(a);
  if (!va) return false;
  const vb = b ? parseTag(b) : null;
  return !vb || compareVersions(va, vb) > 0;
}

/** The release tags a checkout knows. */
export async function localTags(git: Git): Promise<string[]> {
  const r = await git.tryRun("tag", "--list", "v*");
  return r.ok ? r.out.split("\n").filter((t) => parseTag(t) !== null) : [];
}

/** The newest release tag on the checkout's HEAD, or null when HEAD is not a release. */
export async function headTag(git: Git): Promise<string | null> {
  const r = await git.tryRun("tag", "--points-at", "HEAD");
  return r.ok ? (latestTag(r.out.split("\n"))?.tag ?? null) : null;
}

/** Fetches every tag of origin; fails quietly (offline, no origin) with the reason. */
export async function fetchTags(git: Git): Promise<{ ok: boolean; out: string }> {
  if (!(await git.tryRun("remote", "get-url", "origin")).ok) return { ok: false, out: "no origin" };
  return git.tryRun("fetch", "-q", "--tags", "--force", "origin");
}

export type Prepared = { ok: true; commit: string } | { ok: false; why: string };

/**
 * Makes `dir` a checkout of the boros repository detached at `tag`: a clone of `source` (fast and offline) whose
 * origin is `source`'s origin, so later tags come from GitHub. An existing checkout is reused. Installs nothing.
 */
export async function prepareRelease(o: { source: string; dir: string; tag: string }): Promise<Prepared> {
  if (!existsSync(join(o.dir, ".git"))) {
    if (existsSync(o.dir) && readdirSync(o.dir).length > 0)
      return { ok: false, why: `${o.dir} exists and is not a git checkout` };
    const clone = await new Git(o.source).tryRun("clone", "-q", "--no-checkout", o.source, o.dir);
    if (!clone.ok) return { ok: false, why: `git clone failed: ${clone.out}` };
    const url = await new Git(o.source).tryRun("remote", "get-url", "origin");
    if (url.ok) await new Git(o.dir).run("remote", "set-url", "origin", firstLine(url.out));
  }
  const git = new Git(o.dir);
  if (!(await git.tryRun("rev-parse", "-q", "--verify", `refs/tags/${o.tag}`)).ok) {
    // The source may know the tag before origin is reachable from here, or the other way round.
    await git.tryRun("fetch", "-q", "--tags", "--force", o.source);
    await fetchTags(git);
  }
  const commit = await git.tryRun("rev-parse", `refs/tags/${o.tag}^{commit}`);
  if (!commit.ok) return { ok: false, why: `tag ${o.tag} is not in ${o.dir}` };
  const checkout = await git.tryRun("checkout", "-q", "--detach", "--force", o.tag);
  if (!checkout.ok) return { ok: false, why: `git checkout ${o.tag} failed: ${checkout.out}` };
  await git.tryRun("clean", "-fdq");
  return { ok: true, commit: firstLine(commit.out) };
}

/**
 * Runs `fn` holding the release lock, or returns null at once when another process holds it. A lock older than
 * STALE_LOCK_MS is taken over.
 */
export async function withReleaseLock<T>(home: string, fn: () => Promise<T>): Promise<T | null> {
  const lock = join(home, RELEASE_LOCK);
  mkdirSync(home, { recursive: true });
  if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { force: true });
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
  } catch {
    return null;
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** The first line of a git output (Git.tryRun appends stderr). */
function firstLine(out: string): string {
  return out.split("\n")[0]?.trim() ?? "";
}
