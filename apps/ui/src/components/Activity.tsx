import { type ActivityPage, type ActivitySeverity, EventKind } from "@boros/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { useState } from "react";
import {
  type ActivityFilters,
  activityPath,
  isFiltered,
  mergePages,
  NO_FILTERS,
  rowCard,
  SEVERITY_LABEL,
} from "../lib/activity";
import { api } from "../lib/api";

const SEVERITY_TEXT: Record<ActivitySeverity, string> = {
  info: "text-muted",
  warning: "text-warning",
  critical: "text-danger",
};

const FIELD = "rounded-lg border border-border bg-input px-2 py-1 text-sm";

/** What the heart did in a project, from the event log, newest first. */
export function Activity({ project }: { project: string }) {
  const [filters, setFilters] = useState<ActivityFilters>(NO_FILTERS);
  const query = useInfiniteQuery({
    queryKey: ["activity", project, filters],
    queryFn: ({ pageParam }) => api<ActivityPage>("GET", activityPath(project, filters, pageParam)),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: 15_000,
  });
  const rows = mergePages(query.data?.pages ?? []);

  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Activity</h1>
      <p className="mb-4 text-sm text-muted">What the heart did, newest first. Tap a row to open its card.</p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          aria-label="Card"
          placeholder="Card, e.g. #12"
          value={filters.card}
          onChange={(e) => setFilters({ ...filters, card: e.target.value })}
          className={FIELD}
        />
        <select
          aria-label="Kind"
          value={filters.kind}
          onChange={(e) => setFilters({ ...filters, kind: e.target.value as ActivityFilters["kind"] })}
          className={FIELD}
        >
          <option value="">All kinds</option>
          {EventKind.options.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <select
          aria-label="Severity"
          value={filters.severity}
          onChange={(e) =>
            setFilters({ ...filters, severity: e.target.value as ActivityFilters["severity"] })
          }
          className={FIELD}
        >
          <option value="">Any severity</option>
          {(Object.keys(SEVERITY_LABEL) as ActivitySeverity[]).map((s) => (
            <option key={s} value={s}>
              {SEVERITY_LABEL[s]}
            </option>
          ))}
        </select>
        {isFiltered(filters) && (
          <button
            type="button"
            onClick={() => setFilters(NO_FILTERS)}
            className={`${FIELD} hover:text-hover`}
          >
            Clear
          </button>
        )}
      </div>
      {query.isError && (
        <p role="alert" className="text-danger">
          Could not load the activity: {(query.error as Error).message}
        </p>
      )}
      {query.isSuccess && rows.length === 0 && <p className="text-muted">Nothing here.</p>}
      <ul className="divide-y divide-border rounded-xl bg-surface">
        {rows.map((r) => {
          const card = rowCard(r);
          const body = (
            <>
              <span className={clsx("w-16 shrink-0 text-xs uppercase", SEVERITY_TEXT[r.severity])}>
                {r.severity}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {card && <span className="mr-2 font-mono text-sm">{card}</span>}
                {r.text}
              </span>
              <time dateTime={r.at} className="shrink-0 text-xs text-muted">
                {new Date(r.at).toLocaleString()}
              </time>
            </>
          );
          return (
            <li key={r.seq}>
              {card ? (
                <Link
                  to="/p/$project/board"
                  params={{ project }}
                  search={{ card }}
                  className="flex items-center gap-3 px-4 py-2 hover:bg-highlight hover:text-hover transition-colors"
                >
                  {body}
                </Link>
              ) : (
                <div className="flex items-center gap-3 px-4 py-2">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <button
          type="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
          className={`${FIELD} mt-3 disabled:opacity-50 hover:text-hover`}
        >
          {query.isFetchingNextPage ? "Loading…" : "Older"}
        </button>
      )}
    </div>
  );
}
