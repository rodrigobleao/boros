import type { ActivityPage, ActivityRow, ActivitySeverity, EventKind } from "@boros/shared";

/** What the Activity tab filters by; an empty field is not filtered. */
export interface ActivityFilters {
  card: string;
  kind: EventKind | "";
  severity: ActivitySeverity | "";
}

export const NO_FILTERS: ActivityFilters = { card: "", kind: "", severity: "" };

/** The request for a page of a project's activity, with only the filters that are set. */
export function activityPath(project: string, filters: ActivityFilters, before?: number | null): string {
  const q = new URLSearchParams();
  const card = filters.card.trim();
  if (card) q.set("card", card);
  if (filters.kind) q.set("kind", filters.kind);
  if (filters.severity) q.set("severity", filters.severity);
  if (before) q.set("before", String(before));
  const query = q.toString();
  return `/api/projects/${encodeURIComponent(project)}/activity${query ? `?${query}` : ""}`;
}

/** Pages loaded one after another make one list, without a row twice when a page was fetched again. */
export function mergePages(pages: readonly ActivityPage[]): ActivityRow[] {
  const seen = new Set<number>();
  return pages
    .flatMap((p) => p.rows)
    .filter((r) => !seen.has(r.seq) && seen.add(r.seq))
    .sort((a, b) => b.seq - a.seq);
}

/** The card a row opens, or null for a row about boros as a whole. */
export const rowCard = (row: ActivityRow): string | null => row.card;

export const SEVERITY_LABEL: Record<ActivitySeverity, string> = {
  info: "Info",
  warning: "Warning",
  critical: "Critical",
};

/** Whether any filter narrows the list. */
export const isFiltered = (f: ActivityFilters): boolean =>
  f.card.trim() !== "" || f.kind !== "" || f.severity !== "";
