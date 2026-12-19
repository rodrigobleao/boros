import { BUILTIN_ANALYSIS_TYPES, type Project } from "@boros/shared";
import { analysisTypes } from "../analysis/analysis";
import type { Heart } from "../heart";
import { reviewBacklog } from "./backlog";

/**
 * The operator's schedule of analyses (HEART-83, ADR 0087: trigger "schedule"): every built-in type starts by itself
 * once its cadence has passed, in an autonomous chat, so its proposals apply at once and are audited with undo. It runs
 * only while the operator may act (`incidents.operator.enabled`, no kill switch, no open breaker), one analysis per
 * project per tick, and records the start of each in the kv table so a restart repeats none.
 */

const HOUR_MS = 3_600_000;

/** Hours between two scheduled analyses of a type. */
export const ANALYSIS_CADENCE_HOURS: Record<(typeof BUILTIN_ANALYSIS_TYPES)[number], number> = {
  backlog: 24,
  throughput: 24,
  incidents: 24,
  open: 24,
  messages: 168,
  architecture: 168,
};

const key = (project: string, type: string) => `analysis.schedule.${project}.${type}`;

/** The built-in types of this brain whose cadence has passed in the project, the longest overdue first. */
export function dueAnalyses(h: Heart, project: string): string[] {
  const known = new Set(analysisTypes(h.d.paths.brain));
  const now = h.now().getTime();
  const due: { type: string; overdue: number }[] = [];
  for (const type of BUILTIN_ANALYSIS_TYPES) {
    if (!known.has(type)) continue;
    const raw = h.d.db.kvGet(key(project, type));
    const last = raw ? Date.parse(raw) : Number.NaN;
    const overdue = Number.isNaN(last)
      ? Number.POSITIVE_INFINITY
      : now - last - ANALYSIS_CADENCE_HOURS[type] * HOUR_MS;
    if (overdue >= 0) due.push({ type, overdue });
  }
  return due.sort((a, b) => b.overdue - a.overdue).map((d) => d.type);
}

/** Start the most overdue scheduled analysis of each project the operator may act in; returns what started. */
export function runScheduledAnalyses(h: Heart, projects: readonly Project[]): string[] {
  const started: string[] = [];
  for (const project of projects) {
    if (h.operator.holdOf(project.slug)) continue;
    const type = dueAnalyses(h, project.slug)[0];
    if (!type) continue;
    // Recorded before it starts: a start that fails is tried again at the next cadence, never every tick.
    h.d.db.kvSet(key(project.slug, type), h.now().toISOString());
    try {
      if (type === "backlog") reviewBacklog(h, project.slug);
      else h.startAnalysis(project.slug, type, "autonomous");
      started.push(`${project.slug}/${type}`);
    } catch (e) {
      h.d.log?.warn(`scheduled ${type} analysis of ${project.slug} did not start: ${String(e)}`);
    }
  }
  return started;
}
