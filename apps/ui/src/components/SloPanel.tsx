import { useQuery } from "@tanstack/react-query";
import { fetchSloReport } from "../lib/api";
import { type SloBurnState, sloHeadline, sloRows } from "../lib/slo";

const STATE_CLASS: Record<SloBurnState, string> = {
  burned: "text-danger",
  "at risk": "text-warning",
  healthy: "text-success",
};

/**
 * boros's SLOs over their window with their burn state (boros#1201): collapsed to its headline on the home, open on
 * the digest page. Reads GET /api/slo; says so while the heart has not computed them yet.
 */
export function SloPanel({ open = false, className = "" }: { open?: boolean; className?: string }) {
  const slo = useQuery({ queryKey: ["slo"], queryFn: fetchSloReport, refetchInterval: 60_000 });
  if (slo.isPending) return null;
  const report = slo.data;
  const headline = report ? sloHeadline(report) : "SLOs";
  return (
    <details
      open={open}
      className={`rounded-xl border border-border bg-surface px-4 py-3 text-sm ${className}`}
    >
      <summary
        className={`cursor-pointer font-semibold hover:text-hover transition-colors ${report?.burned ? "text-danger" : ""}`}
      >
        {headline}
      </summary>
      {slo.error && (
        <p role="alert" className="mt-2 text-danger">
          Could not load the SLOs: {slo.error.message}
        </p>
      )}
      {!slo.error && !report && <p className="mt-2 text-muted">The SLOs are not computed yet.</p>}
      {report && (
        <ul className="mt-2 flex flex-col gap-1">
          {sloRows(report).map((row) => (
            <li key={row.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className={`font-semibold ${STATE_CLASS[row.state]}`}>{row.state}</span>
              <span>{row.label}</span>
              <span className="text-muted">
                {row.value} (target {row.target}), {row.bad}, {row.budget}
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
