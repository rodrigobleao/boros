import type { Digest } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { digestPath } from "../lib/digest";
import { actOnSweepItem, showSweep, sweepMetricRows } from "../lib/sweep";
import { CardLinks, CardText } from "./CardLink";

const ACTION = "text-link underline hover:text-hover transition-colors";

/**
 * The digest page's sweep section (HEART-126): the open sweep ledger, each item promotable to a card or droppable
 * with a reason (both undo log entries), and the ledger's metrics. Reads the same query as the digest.
 */
export function SweepSection({ project }: { project: string }) {
  const qc = useQueryClient();
  const digest = useQuery({
    queryKey: ["digest", project],
    queryFn: () => api<Digest>("GET", digestPath(project)),
    refetchInterval: 60_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null>(null);
  const sweep = digest.data?.sweep;
  if (!showSweep(sweep)) return null;
  const act = async (item: { id: number; title: string }, verb: "promote" | "drop") => {
    setBusy(true);
    setError(null);
    try {
      const said = await actOnSweepItem(project, item, verb, {
        confirm: (q) => window.confirm(q),
        prompt: (q) => window.prompt(q),
        request: (method, path, body) => api(method, path, body),
      });
      if (said !== null) setReply(said);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["digest", project] });
    }
  };
  return (
    <CardLinks project={project}>
      <section className="mx-auto mb-6 max-w-3xl px-4">
        <h3 className="mb-1 px-1 text-sm font-semibold">Sweep ledger ({sweep.open.length} open)</h3>
        <dl className="mb-2 grid grid-cols-3 gap-2 text-sm">
          {sweepMetricRows(sweep.metrics).map((row) => (
            <div key={row.label} className="rounded-xl border border-border bg-surface p-2" title={row.hint}>
              <dt className="text-muted">{row.label}</dt>
              <dd className="font-semibold">{row.value}</dd>
            </div>
          ))}
        </dl>
        {error && (
          <p role="alert" className="mb-2 text-danger">
            {error}
          </p>
        )}
        {reply && <p className="mb-2 text-muted">{reply}</p>}
        <ul className="flex flex-col gap-2">
          {sweep.open.map((item) => (
            <li key={item.id} className="rounded-xl border border-border bg-surface p-3 text-sm">
              <p className="break-words">
                sweep #{item.id} {item.title} <span className="text-muted">({item.path})</span>
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words text-muted">
                <CardText text={`${item.detail} Found by ${item.card}.`} />
              </p>
              <div className="mt-2 flex gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(item, "promote")}
                  className={ACTION}
                >
                  Promote to card
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(item, "drop")}
                  className={ACTION}
                >
                  Drop
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </CardLinks>
  );
}
