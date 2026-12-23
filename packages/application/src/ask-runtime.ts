import { type Instant, InstantSchema, MAX_SUMMARY_CHARS, MS_PER_MINUTE } from "@boros/kernel";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import type { Isolation, RunLimits, RunReport, RunRequest } from "./run-contract.ts";

/**
 * What the two kinds of work that an agent does have in common: a run of a step and a review of a
 * change are both asked of a runtime, found again when they already happened, limited by the
 * policy, and put off when the runtime cannot take them.
 */

/**
 * A runtime that refuses work and names an instant that already passed is asked again after this
 * long, so a mistaken answer becomes one request a minute instead of a loop.
 */
const SHORTEST_POSTPONEMENT_MS = MS_PER_MINUTE;

/** What ends a text that was cut, so that the next agent to read it knows there was more. */
const CUT_MARK = " [cut]";

/** Cuts a text to a length, with a mark where it was cut. */
export function clipTo(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - CUT_MARK.length)}${CUT_MARK}`;
}

export function clip(text: string): string {
  return clipTo(text, MAX_SUMMARY_CHARS);
}

/**
 * When a runtime said it takes work again: the instant it gave when it is still to come, a short
 * pause when that instant passed, and the interval of the policy when it said nothing at all.
 */
function toldOrPause(app: Pick<Application, "policy">, now: Instant, told: Instant | undefined): number {
  if (told === undefined) return now + app.policy.quota.retryMinutes * MS_PER_MINUTE;
  return told > now ? told : now + SHORTEST_POSTPONEMENT_MS;
}

/**
 * Until when to wait for a runtime: what it said, but never past the longest hold of the policy,
 * since a limit may be lifted before the instant a runtime named, and the interval for a runtime
 * that said nothing may be set longer than that hold.
 */
export function waitUntil(app: Pick<Application, "clock" | "policy">, told: Instant | undefined): Instant {
  const now = app.clock.now();
  const longest = now + app.policy.quota.longestHoldMinutes * MS_PER_MINUTE;
  return InstantSchema.parse(Math.min(toldOrPause(app, now, told), longest));
}

/**
 * What a run in a project may touch: what the installation allows, with the repository of the
 * project kept out of reach. An agent reads the history through its workspace and never writes it:
 * the commits of a stream are made by boros, and so is every move of the trunk.
 */
export function isolationFor(app: Pick<Application, "isolation">, project: ProjectConfig): Isolation {
  const protectedPaths = [...new Set([...app.isolation.protectedPaths, project.repository])];
  return { ...app.isolation, protectedPaths };
}

export function limitsOf(app: Pick<Application, "policy">): RunLimits {
  return {
    costUsd: app.policy.budget.runUsd,
    timeoutMs: app.policy.budget.runMinutes * MS_PER_MINUTE,
  };
}

/**
 * The report of the work that an effect asked for, unless it already happened. If the process died
 * while an agent worked, the work is found again here and waited for: `request` is not even built,
 * so its workspace is not touched and nothing is paid twice.
 */
export async function reportOf(
  app: Application,
  pending: PendingEffect,
  request: () => Promise<RunRequest>,
): Promise<RunReport> {
  const earlier = await app.runtime.resume({ stream: pending.stream, id: pending.id });
  return earlier ?? (await app.runtime.start(await request()));
}
