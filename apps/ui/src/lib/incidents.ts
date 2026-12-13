import type { Incident, IncidentsView, OperatorModeRow } from "@boros/shared";

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;

/** Open incidents, the worst first, then the oldest. */
export function sortIncidents(incidents: readonly Incident[]): Incident[] {
  return [...incidents].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.id - b.id,
  );
}

/** How often the problem occurred: nothing is said for a problem seen once. */
export const repeatLabel = (count: number): string => (count > 1 ? `seen ${count} times` : "seen once");

/** The evidence's facts as `name: value` lines, in the order the detector wrote them. */
export function evidenceLines(incident: Incident): string[] {
  const facts = Object.entries(incident.evidence.facts).map(
    ([k, v]) => `${k}: ${v === null ? "none" : String(v)}`,
  );
  const events = incident.evidence.events.length;
  return events > 0 ? [...facts, `${events} ${events === 1 ? "event" : "events"} in the log`] : facts;
}

/** An operator row: its mode and how its proposals fared while it only watched. */
export function operatorLine(row: OperatorModeRow): string {
  const total = row.hits + row.misses;
  const rate = total === 0 ? "no proposals yet" : `${Math.round((row.hits / total) * 100)}% of ${total}`;
  return `${row.mode}: ${row.hits} ${row.hits === 1 ? "hit" : "hits"}, ${row.misses} ${row.misses === 1 ? "miss" : "misses"} (${rate})`;
}

/** The view sorted for the page; an incident with no operator row shows the default, shadow with no record. */
export function incidentsPage(view: IncidentsView): {
  incidents: Incident[];
  operator: OperatorModeRow[];
} {
  return {
    incidents: sortIncidents(view.incidents),
    operator: [...view.operator].sort((a, b) => a.detector.localeCompare(b.detector)),
  };
}
