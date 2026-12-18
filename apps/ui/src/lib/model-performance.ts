import type { ModelPerformanceCell, Risk, Role } from "@boros/shared";

/** Cells with fewer sessions than this are flagged: their figures say little. */
export const SMALL_SAMPLE_BELOW = 5;

export interface PerformanceFilters {
  role: Role | "";
  risk: Risk | "";
}

export interface PerformanceRow {
  key: string;
  role: Role;
  risk: Risk;
  runtime: string;
  model: string;
  /** The model asked for, when a fallback made another one answer. */
  requestedModel: string | null;
  samples: number;
  smallSample: boolean;
  merged: number;
  modelFailures: number;
  quotaFailures: number;
  open: number;
  retries: number;
  manualRetries: number;
  duration: string;
  tokens: string;
}

/** The request path, carrying the filters that are set. */
export function performanceUrl(project: string, filters: PerformanceFilters): string {
  const query = new URLSearchParams();
  if (filters.role) query.set("role", filters.role);
  if (filters.risk) query.set("risk", filters.risk);
  const qs = query.toString();
  return `/api/projects/${encodeURIComponent(project)}/model-performance${qs ? `?${qs}` : ""}`;
}

/** A missing figure is "unknown", never 0. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "unknown";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.round(ms / 1000)}s`;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatTokens(tokens: number | null): string {
  if (tokens === null) return "unknown";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function performanceRows(
  cells: readonly ModelPerformanceCell[],
  threshold = SMALL_SAMPLE_BELOW,
): PerformanceRow[] {
  return cells.map((cell) => ({
    key: [cell.role, cell.risk, cell.runtime, cell.requestedModel, cell.observedModel].join("/"),
    role: cell.role,
    risk: cell.risk,
    runtime: cell.runtime,
    model: cell.observedModel,
    requestedModel: cell.requestedModel === cell.observedModel ? null : cell.requestedModel,
    samples: cell.samples,
    smallSample: cell.samples < threshold,
    merged: cell.outcomes.merged,
    modelFailures: cell.outcomes.modelFailures,
    quotaFailures: cell.quotaFailures,
    open: cell.outcomes.open,
    retries: cell.retries,
    manualRetries: cell.manualRetries,
    duration: formatDuration(cell.durationMs),
    tokens: formatTokens(cell.tokens),
  }));
}

/** Loads the rows for the filters; `get` is the heart's GET (a fake in tests). */
export async function loadPerformanceRows(
  project: string,
  filters: PerformanceFilters,
  get: (url: string) => Promise<{ cells: ModelPerformanceCell[] }>,
): Promise<PerformanceRow[]> {
  return performanceRows((await get(performanceUrl(project, filters))).cells);
}
