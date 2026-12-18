import type { RuntimeId, UsageSnapshot } from "@boros/shared";
import { z } from "zod";
import { type ReaderFailure, readerFailures } from "../feast/usage";
import { parallelismNow } from "./queues";
import { projectsOf } from "./scope";
import { defineTool, type InspectorContext } from "./types";

type Window = UsageSnapshot["session"];

/** One quota window in the vendor-neutral shape: how much of it is used and when it resets. */
function window(w: Window) {
  return {
    utilizationPct: w.usedPct,
    resetsAt: w.resetsAt,
    lengthMinutes: w.minutes,
    readAt: w.readAt,
    ...(w.unknownSince ? { unknownSince: w.unknownSince } : {}),
  };
}

/** A window of a runtime that has no reading at all. */
const NO_READING = { utilizationPct: null, resetsAt: null, lengthMinutes: null, readAt: null };

/** Every runtime with a reading: those read since boot, and those whose last reading was saved before it. */
function readRuntimes(ctx: InspectorContext): Set<RuntimeId> {
  const stored = ctx.db
    .all<{ runtime: RuntimeId }>("SELECT DISTINCT runtime FROM usage")
    .map((r) => r.runtime);
  return new Set([...ctx.usage.all().map((u) => u.runtime), ...stored]);
}

/** Every runtime with a reading, and every runtime whose reader failed on its last read. */
function runtimes(ctx: InspectorContext, failures: ReaderFailure[]): RuntimeId[] {
  return [...new Set([...readRuntimes(ctx), ...failures.map((f) => f.runtime)])].sort();
}

/** The pauses in force in the session's reach: cards waiting for a quota window, paused eats, paused interviews. */
function pauses(ctx: InspectorContext, project: string | null) {
  const mine = (p: string) => project === null || p === project;
  const cards = ctx.db
    .all<{
      project: string;
      card_id: string;
      runtime: string | null;
      quota_window: string;
      wake_at: string;
      parked: number;
    }>(
      "SELECT project, card_id, runtime, quota_window, wake_at, parked FROM quota_wakeups WHERE consumed_at IS NULL ORDER BY wake_at, project, card_id",
    )
    .filter((r) => mine(r.project))
    .map((r) => ({
      kind: "card" as const,
      project: r.project,
      card: r.card_id,
      runtime: r.runtime,
      window: r.quota_window,
      wakesAt: r.wake_at,
      parked: r.parked === 1,
    }));
  const eats = ctx.db
    .all<{ project: string; reason: string | null }>(
      "SELECT project, reason FROM eats WHERE state = 'paused' ORDER BY project",
    )
    .filter((r) => mine(r.project))
    .map((r) => ({ kind: "eat" as const, project: r.project, reason: r.reason }));
  const interviews = ctx.interviews
    .pausedByQuota()
    .filter((p) => mine(p.project))
    .map((p) => ({
      kind: "interview" as const,
      project: p.project,
      card: p.card,
      runtime: p.runtime,
      window: p.window,
      wakesAt: p.retryAt,
    }));
  return [...cards, ...eats, ...interviews];
}

const inspectEconomy = defineTool({
  name: "inspect_economy",
  description:
    "Show the economy as JSON: each runtime's quota reading per window (session, weekly) with utilization and reset time, and its quota reader's last failure (cause and time) when the reader failed since its last good read, the pauses in force (cards waiting for a quota window, paused eats, interviews paused for quota) with their wake times, and the parallelism decision with what limits it.",
  input: {
    project: z
      .string()
      .max(80)
      .optional()
      .describe("Only this project's pauses; a project's own session sees its own only."),
  },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const failures = readerFailures(ctx.db);
    const read = readRuntimes(ctx);
    const quota = runtimes(ctx, failures).map((runtime) => {
      // A runtime known only by its failing reader has no reading to show; usage.get would also record its plan,
      // and an inspector writes nothing (ADR 0049).
      const u = read.has(runtime) ? ctx.usage.get(runtime) : null;
      const failed = failures.find((f) => f.runtime === runtime);
      return {
        runtime,
        session: u ? window(u.session) : NO_READING,
        weekly: u ? window(u.weekly) : NO_READING,
        // The reader failed on its last read: the windows above are the reading kept from before (boros#1349).
        ...(failed ? { readerFailure: { cause: failed.cause, at: failed.at } } : {}),
      };
    });
    const p = parallelismNow(ctx);
    const max = ctx.settings().scheduler.maxAgents;
    return JSON.stringify(
      {
        at: ctx.now().toISOString(),
        quota,
        rateLimitedRecently: ctx.usage.rateLimitedRecently(),
        pauses: pauses(ctx, reach.project),
        parallelism: {
          running: p.active,
          resuming: p.resuming,
          couldStart: p.startable,
          allowed: p.decision.allowed,
          limitedBy:
            p.decision.limitedBy ??
            (p.decision.allowed >= max
              ? `scheduler.maxAgents (${max})`
              : "the cards that can start: nothing else holds the limit"),
        },
      },
      null,
      2,
    );
  },
});

export const economyTools = [inspectEconomy];
