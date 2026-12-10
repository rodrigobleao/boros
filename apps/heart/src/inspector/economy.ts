import type { RuntimeId, UsageSnapshot } from "@boros/shared";
import { z } from "zod";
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

/** Every runtime with a reading: those read since boot, and those whose last reading was saved before it. */
function runtimes(ctx: InspectorContext): RuntimeId[] {
  const stored = ctx.db
    .all<{ runtime: RuntimeId }>("SELECT DISTINCT runtime FROM usage")
    .map((r) => r.runtime);
  return [...new Set([...ctx.usage.all().map((u) => u.runtime), ...stored])].sort();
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
    "Show the economy as JSON: each runtime's quota reading per window (session, weekly) with utilization and reset time, the pauses in force (cards waiting for a quota window, paused eats, interviews paused for quota) with their wake times, and the parallelism decision with what limits it.",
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
    const quota = runtimes(ctx).map((runtime) => {
      const u = ctx.usage.get(runtime);
      return { runtime, session: window(u.session), weekly: window(u.weekly) };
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
