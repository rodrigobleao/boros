import { type ModelPerformanceResponse, RISK_LEVELS, type Risk, ROLES, type Role } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { loadPerformanceRows, type PerformanceFilters, type PerformanceRow } from "../lib/model-performance";

const SELECT = "rounded-lg border border-border bg-input px-2 py-1";

function Figures({ row }: { row: PerformanceRow }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm md:contents">
      <div className="md:table-cell">
        <dt className="text-muted md:hidden">Sessions</dt>
        <dd>
          {row.samples}
          {row.smallSample && (
            <span className="ml-1 rounded bg-warning-soft px-1 text-warning">small sample</span>
          )}
        </dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Merged</dt>
        <dd>{row.merged}</dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Failed</dt>
        <dd>{row.modelFailures}</dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Quota</dt>
        <dd>{row.quotaFailures}</dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Retries</dt>
        <dd>
          {row.retries} auto · {row.manualRetries} manual
        </dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Time</dt>
        <dd>{row.duration}</dd>
      </div>
      <div>
        <dt className="text-muted md:hidden">Tokens</dt>
        <dd>{row.tokens}</dd>
      </div>
    </dl>
  );
}

/** The table of rows: stacked cards on a narrow screen (no horizontal scroll), a wide grid from md up. */
export function PerformanceRows({ rows }: { rows: PerformanceRow[] }): React.JSX.Element {
  if (!rows.length) return <p className="text-muted">No sessions in this period.</p>;
  return (
    <ul className="flex flex-col gap-3 md:gap-0 md:divide-y md:divide-border" data-layout="stacked-cards">
      {rows.map((row) => (
        <li
          key={row.key}
          className="flex flex-col gap-2 rounded-2xl bg-surface p-4 break-words md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,3fr)] md:items-center md:rounded-none md:bg-transparent md:px-0 md:py-2"
        >
          <div>
            <p className="font-semibold">
              {row.model} · {row.runtime}
            </p>
            <p className="text-sm text-muted">
              {row.role} · {row.risk} risk
              {row.requestedModel && ` · asked for ${row.requestedModel}`}
            </p>
          </div>
          <Figures row={row} />
        </li>
      ))}
    </ul>
  );
}

export function ModelPerformance({ project }: { project: string }): React.JSX.Element {
  const [filters, setFilters] = useState<PerformanceFilters>({ role: "", risk: "" });
  const q = useQuery({
    queryKey: ["model-performance", project, filters.role, filters.risk],
    queryFn: () => loadPerformanceRows(project, filters, (url) => api<ModelPerformanceResponse>("GET", url)),
  });
  return (
    <section className="mb-4 rounded-2xl bg-surface p-4">
      <h2 className="text-lg font-semibold">Model performance</h2>
      <p className="mb-3 text-sm text-muted">
        What each model actually did, from the last 30 days of history.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <label className="flex items-center gap-1 text-sm">
          Role
          <select
            className={SELECT}
            value={filters.role}
            onChange={(e) => setFilters({ ...filters, role: e.target.value as Role | "" })}
          >
            <option value="">all</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-sm">
          Risk
          <select
            className={SELECT}
            value={filters.risk}
            onChange={(e) => setFilters({ ...filters, risk: e.target.value as Risk | "" })}
          >
            <option value="">all</option>
            {RISK_LEVELS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
      </div>
      {q.isError && <p role="alert">Could not load model performance.</p>}
      {q.data && <PerformanceRows rows={q.data} />}
      {!q.data && !q.isError && <p className="text-muted">Loading…</p>}
    </section>
  );
}
