import type { IncidentsView } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api } from "../lib/api";
import { evidenceLines, incidentsPage, operatorLine, repeatLabel } from "../lib/incidents";

/** The project's open incidents, and how the operator treats each type of them. */
export function Incidents({ project }: { project: string }) {
  const query = useQuery({
    queryKey: ["incidents", project],
    queryFn: () => api<IncidentsView>("GET", `/api/projects/${encodeURIComponent(project)}/incidents`),
    refetchInterval: 15_000,
  });
  const view = query.data ? incidentsPage(query.data) : null;

  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Incidents</h1>
      <p className="mb-4 text-sm text-muted">
        Open problems, one per cause. An incident resolves once its detector stays quiet.
      </p>
      {query.isError && (
        <p role="alert" className="text-danger">
          Could not load the incidents: {(query.error as Error).message}
        </p>
      )}
      {view && view.incidents.length === 0 && <p className="mb-4 text-muted">No open incidents.</p>}
      <ul className="mb-6 flex flex-col gap-3">
        {view?.incidents.map((i) => (
          <li key={i.id} className="rounded-xl bg-surface px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{i.summary}</span>
              <span className="rounded-full bg-accent-soft px-2 text-xs">{i.state}</span>
              <span className="text-xs uppercase text-muted">{i.severity}</span>
              <span className="text-xs text-muted">{repeatLabel(i.count)}</span>
              {i.card && (
                <Link
                  to="/p/$project/board"
                  params={{ project }}
                  search={{ card: i.card }}
                  className="ml-auto font-mono text-sm hover:text-hover"
                >
                  {i.card}
                </Link>
              )}
            </div>
            <p className="text-sm text-muted">{i.detector}</p>
            <ul className="mt-1 text-sm">
              {evidenceLines(i).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <h2 className="mb-2 font-semibold">Operator</h2>
      {view && view.operator.length === 0 ? (
        <p className="text-sm text-muted">The operator has no record yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl bg-surface">
          {view?.operator.map((o) => (
            <li key={o.detector} className="flex justify-between gap-3 px-4 py-2 text-sm">
              <span>{o.detector}</span>
              <span className="text-muted">{operatorLine(o)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
