import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import type { Db } from "../db/database";
import { DbOutbox, newOutboxEntry } from "../github/outbox";
import { MAX_BOOT_ATTEMPTS } from "./deploy-guard";
import { DEPLOY_FILE } from "./updater";

/**
 * The boot probe (HEART-154, ADR 0076): after a self-update, the new release counts as healthy only once it proved it
 * can do its work: each project lists its cards from their storage and writes and reads back a harmless value, and the
 * heart runs one full tick. A release that fails it is rolled back by the deploy guard, like one that does not stay up.
 */

/** Failed probes (other than the network's) before the release counts as broken. */
export const PROBE_TRIES = 3;
/** The wait between two probes. */
export const PROBE_RETRY_MS = 30_000;

export interface BootProbeDeps {
  projects: () => Project[];
  /** A project's cards, read from their storage (never a cache). */
  listCards: (project: Project) => Promise<Card[]>;
  /** Writes a harmless value for the project and reads it back; throws when it cannot. */
  roundTrip: (project: Project) => Promise<void> | void;
  /** One full tick of the heart. */
  tick: () => Promise<unknown>;
  /** Whether a failure is the network's: it proves nothing about the release, and the probe waits for it. */
  offline: (e: unknown) => Promise<boolean>;
  wait?: (ms: number) => Promise<void>;
  /** True once the heart stopped: the probe gives up without a verdict. */
  stopped?: () => boolean;
  tries?: number;
  retryMs?: number;
}

export type ProbeOutcome =
  | { ok: true }
  /** The release failed the probe `tries` times: `why` is the last failure. */
  | { ok: false; why: string }
  /** The heart stopped before the probe could tell. */
  | { ok: null };

class StepError extends Error {
  constructor(
    readonly step: string,
    override readonly cause: unknown,
  ) {
    super(`${step}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw new StepError(name, e);
  }
}

/** One probe: every project's round trip, then a tick. Throws a StepError naming the step that failed. */
async function probeOnce(d: BootProbeDeps): Promise<void> {
  for (const project of d.projects()) {
    await step(`${project.slug}: listing its cards`, () => d.listCards(project));
    await step(`${project.slug}: writing and reading back`, () => d.roundTrip(project));
  }
  await step("the first full tick", () => d.tick());
}

/**
 * Probes until the release passes, fails `tries` times, or the heart stops. A failure of the network does not count:
 * the probe waits for the connection and tries again.
 */
export async function probeBoot(d: BootProbeDeps): Promise<ProbeOutcome> {
  const tries = d.tries ?? PROBE_TRIES;
  const retryMs = d.retryMs ?? PROBE_RETRY_MS;
  const wait = d.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
  let failed = 0;
  for (;;) {
    if (d.stopped?.()) return { ok: null };
    try {
      await probeOnce(d);
      return { ok: true };
    } catch (e) {
      const cause = e instanceof StepError ? e.cause : e;
      if (!(await d.offline(cause))) {
        failed += 1;
        if (failed >= tries) return { ok: false, why: e instanceof Error ? e.message : String(e) };
      }
    }
    await wait(retryMs);
  }
}

/**
 * The harmless write of the round trip: an entry in the GitHub outbox (ADR 0067), read back and removed, in one
 * transaction, so no replay ever sends it, even if the heart dies halfway.
 */
export function outboxRoundTrip(db: Db, repo: string, now: Date): void {
  const outbox = new DbOutbox(db);
  db.tx(() => {
    const entry = newOutboxEntry(repo, 0, `boros boot probe ${now.toISOString()}`, "boot-probe", now);
    outbox.add(entry);
    const back = outbox.leftBy("").find((e) => e.id === entry.id);
    outbox.remove(entry.id);
    if (!back || back.body !== entry.body || back.repo !== repo)
      throw new Error("the outbox did not give back what was written to it");
  });
}

/**
 * Asks the deploy guard to roll the running release back at the next boot (the existing rollback path, ADR 0014): its
 * boots are used up, and the reason is kept for the notification the rolled-back heart sends. False when there is no
 * update to roll back (the record was cleared).
 */
export function requestRollback(home: string, reason: string): boolean {
  const file = join(home, DEPLOY_FILE);
  if (!existsSync(file)) return false;
  let record: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return false;
    record = parsed as Record<string, unknown>;
  } catch {
    return false;
  }
  if (record.rolledBack) return false;
  writeFileSync(file, JSON.stringify({ ...record, attempts: MAX_BOOT_ATTEMPTS, reason }, null, 2));
  return true;
}
