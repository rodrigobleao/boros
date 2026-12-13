import { BOROS_SLUG, type SloIdName, type SloReportView, type SloResultView } from "@boros/shared";

/** What each of boros's SLOs promises (apps/heart/src/slo), in the words the panel shows. */
const SLO_LABELS: Record<SloIdName, string> = {
  decisions: "No lost approvals or decisions",
  release: "Heart runs the newest release",
  board: "Board fresh with GitHub",
  ready: "Ready cards start in time",
  blocked: "Blocked cards get a remedy",
};

/** An SLO's burn state: burned (over its budget), at risk (under a quarter of its budget left) or healthy. */
export type SloBurnState = "burned" | "at risk" | "healthy";

/** Below this share of error budget left, an SLO not yet burned is at risk. */
export const AT_RISK_BUDGET = 0.25;

/** One SLO as the panel shows it. */
export interface SloRow {
  id: SloIdName;
  label: string;
  value: string;
  target: string;
  bad: string;
  budget: string;
  state: SloBurnState;
}

/** A share 0..1 as a percentage with at most one decimal (`99.5%`, `100%`). */
export function percent(share: number): string {
  return `${Math.round(share * 1000) / 10}%`;
}

/** The burn state of one SLO. */
export function burnState(slo: SloResultView): SloBurnState {
  if (slo.burned) return "burned";
  return slo.budgetLeft < AT_RISK_BUDGET ? "at risk" : "healthy";
}

/** The window of the report's SLOs in whole days (7 by default); null with no SLO. */
export function windowDays(report: SloReportView): number | null {
  const first = report.slos[0];
  if (!first) return null;
  return Math.round((Date.parse(first.window.to) - Date.parse(first.window.from)) / 86_400_000);
}

/** The panel's rows, one per SLO in the report's order. */
export function sloRows(report: SloReportView): SloRow[] {
  return report.slos.map((s) => ({
    id: s.id,
    label: SLO_LABELS[s.id],
    value: percent(s.value),
    target: percent(s.target),
    bad: s.total === 0 ? "nothing counted" : `${s.bad} of ${s.total} bad`,
    budget: `${percent(s.budgetLeft)} budget left`,
    state: burnState(s),
  }));
}

/** The panel's heading: the window and, when an SLO is burned, that features wait (the error budget policy). */
export function sloHeadline(report: SloReportView): string {
  const days = windowDays(report);
  const title = days === null ? "SLOs" : `SLOs (${days}-day window)`;
  if (report.burned) return `${title}: error budget burned, features wait`;
  const atRisk = report.slos.filter((s) => burnState(s) === "at risk").length;
  return atRisk > 0 ? `${title}: ${atRisk} at risk` : `${title}: all healthy`;
}

/**
 * Whether a page shows boros's SLOs: they measure boros itself, so the general home (no project) and the boros
 * project's home and digest show them, like the boros project's digest does (boros#1200).
 */
export function showSlo(project: string | null): boolean {
  return project === null || project === BOROS_SLUG;
}
