import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Step } from "./status";

/**
 * The crash-loop rollback (HEART-90). The watchdog shares no code with the heart, so it goes through the heart's own
 * release mechanism (HEART-50, ADR 0042) by its files: it writes the deploy record (`deploy.json`) the heart's deploy
 * guard reads at boot as a release that used up its boot attempts, and blocks the tag in `release-blocked.json`. At the
 * next boot the guard checks out the release to go back to (with its schema-floor and stable rules), installs it and
 * exits, launchd starts the older release, and that heart tells the user why it was rolled back. These file names and
 * shapes repeat apps/heart/src/update (updater.ts DeployRecord, deploy-guard.ts, release-checkout.ts): change both
 * sides together.
 */

/** `boros watchdog rollback` creates this file in the watchdog's folder; the watchdog takes it on its next poll. */
export const ROLLBACK_REQUEST_FILE = "rollback-request";
/** This many crashes of the heart ... */
export const CRASH_LOOP_CRASHES = 3;
/** ... within this window are a crash loop. */
export const CRASH_LOOP_WINDOW_MS = 10 * 60_000;
/** Only a release deployed less than this long ago is rolled back for a crash loop. */
export const FRESH_DEPLOY_MS = 60 * 60_000;
/** The deploy guard rolls back at the boot after this many (MAX_BOOT_ATTEMPTS in deploy-guard.ts). */
export const GUARD_BOOT_ATTEMPTS = 3;

const DEPLOY_FILE = "deploy.json";
const BLOCKED_FILE = "release-blocked.json";

/** The release tag of a heart version from /api/health (`0.4.36` → `v0.4.36`), or null when it is not a release. */
export function releaseTag(version: string | null | undefined): string | null {
  return version && /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : null;
}

/** True, and the request removed, when `boros watchdog rollback` asked for a rollback. */
export function takeRollbackRequest(dir: string): boolean {
  const file = join(dir, ROLLBACK_REQUEST_FILE);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

/** The crashes recorded in `steps` at or after `since` (epoch ms). */
export function crashesSince(steps: Step[], since: number): number {
  return steps.filter((s) => s.kind === "crash" && Date.parse(s.at) >= since).length;
}

/** The fields of deploy.json the rollback reads and writes. */
interface DeployRecord {
  from: string;
  to: string;
  at: string;
  attempts: number;
  rolledBack?: boolean;
  channel?: string;
  fromTag?: string | null;
  toTag?: string;
  reason?: string;
  [key: string]: unknown;
}

function readDeploy(home: string): DeployRecord | null {
  const file = join(home, DEPLOY_FILE);
  if (!existsSync(file)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.from !== "string" || typeof r.to !== "string" || typeof r.attempts !== "number") return null;
    return r as DeployRecord;
  } catch {
    // A damaged record: the guard ignores it too, so the watchdog writes a new one.
    return null;
  }
}

/** The tags that must never run again. A missing or unreadable file blocks nothing. */
export function blockedTags(home: string): string[] {
  const file = join(home, BLOCKED_FILE);
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function writeAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}

function blockTag(home: string, tag: string): void {
  const blocked = blockedTags(home);
  if (blocked.includes(tag)) return;
  writeAtomic(join(home, BLOCKED_FILE), [...blocked, tag]);
}

type Version = [number, number, number];

function parse(tag: string): Version | null {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Runs git in a folder; the output trimmed, or null when it failed. */
export type GitRunner = (dir: string, args: string[]) => string | null;

export const git: GitRunner = (dir, args) => {
  try {
    return execFileSync("git", args, { cwd: dir, stdio: "pipe", timeout: 30_000 }).toString().trim();
  } catch {
    return null;
  }
};

export interface RollbackInput {
  /** The boros state folder (deploy.json, release-blocked.json). */
  home: string;
  /** The release checkout (`<home>/release`). */
  repoDir: string;
  /** The release tag that misbehaves. */
  failing: string;
  /** The version the watchdog saw running before it, when it knows one. */
  seenPrevious: string | null;
  /** Why, as the rolled-back heart reports it after the release name (`v0.4.36 <reason>`). */
  reason: string;
  now: Date;
  git?: GitRunner;
}

export type RollbackResult = { ok: true; target: string } | { ok: false; why: string };

/**
 * The previous good tag: the release the watchdog saw before `failing` when it is older and not blocked, otherwise
 * the newest older release the checkout knows that is not blocked.
 */
function previousTag(o: RollbackInput, run: GitRunner, blocked: string[]): string | null {
  const failing = parse(o.failing);
  if (!failing) return null;
  const good = (tag: string): boolean => {
    const v = parse(tag);
    return v !== null && compare(v, failing) < 0 && !blocked.includes(tag);
  };
  const seen = releaseTag(o.seenPrevious);
  if (seen && good(seen) && run(o.repoDir, ["rev-parse", "-q", "--verify", `refs/tags/${seen}`]) !== null)
    return seen;
  const tags = (run(o.repoDir, ["tag", "--list", "v*"]) ?? "").split("\n").filter(good);
  tags.sort((a, b) => compare(parse(b) ?? [0, 0, 0], parse(a) ?? [0, 0, 0]));
  return tags[0] ?? null;
}

/**
 * Starts the rollback of `failing` through the deploy guard: records it as a release that used up its boot attempts,
 * going back to the previous good tag, and blocks it. The caller then restarts the heart, whose next boot runs the
 * guard. Refused when the guard already rolled it back, the tag is already blocked, or no earlier release exists.
 */
export function startRollback(o: RollbackInput): RollbackResult {
  const run = o.git ?? git;
  const record = readDeploy(o.home);
  if (record?.rolledBack)
    return {
      ok: false,
      why: `the deploy guard already rolled back ${record.toTag ?? record.to.slice(0, 7)}`,
    };
  const blocked = blockedTags(o.home);
  if (blocked.includes(o.failing))
    return { ok: false, why: `${o.failing} is already blocked (rolled back or refused before)` };
  let next: DeployRecord;
  let target: string;
  if (record && record.channel === "release" && record.toTag === o.failing) {
    // The guard is still counting this release's boots: it rolls back at the next one, to what ran before.
    target = record.fromTag ?? record.from.slice(0, 7);
    next = { ...record, attempts: Math.max(record.attempts, GUARD_BOOT_ATTEMPTS), reason: o.reason };
  } else {
    const previous = previousTag(o, run, blocked);
    if (!previous)
      return { ok: false, why: `no release older than ${o.failing} that is not blocked in ${o.repoDir}` };
    const from = run(o.repoDir, ["rev-parse", `refs/tags/${previous}^{commit}`]);
    if (!from) return { ok: false, why: `${previous} is not in ${o.repoDir}` };
    const to = run(o.repoDir, ["rev-parse", `refs/tags/${o.failing}^{commit}`]) ?? o.failing;
    target = previous;
    next = {
      from,
      to,
      at: o.now.toISOString(),
      attempts: GUARD_BOOT_ATTEMPTS,
      channel: "release",
      fromTag: previous,
      toTag: o.failing,
      reason: o.reason,
    };
  }
  try {
    mkdirSync(o.home, { recursive: true });
    writeAtomic(join(o.home, DEPLOY_FILE), next);
    blockTag(o.home, o.failing);
  } catch (e) {
    return {
      ok: false,
      why: `cannot write the rollback in ${o.home}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return { ok: true, target };
}
