import type { Decision } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { acceptDecision, decisionCards, decisionRows, decisionsPath, swapDecision } from "../lib/decisions";

const STATE_TEXT = {
  provisional: "text-status-attention",
  accepted: "text-status-done",
  swapped: "text-muted",
} as const;

/** The decision ledger of a project (ADR 0025): its cards' links, with accept and swap. */
export function DecisionList({ project }: { project: string }) {
  const qc = useQueryClient();
  const [card, setCard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["decisions", project],
    queryFn: () => api<Decision[]>("GET", decisionsPath(project)),
    refetchInterval: 30_000,
  });
  const decisions = list.data ?? [];
  const rows = decisionRows(decisions, card || undefined);
  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    await qc.invalidateQueries({ queryKey: ["decisions", project] });
  };
  const deps = {
    confirm: (q: string) => window.confirm(q),
    prompt: (q: string) => window.prompt(q),
    request: (method: string, path: string, body?: unknown) => api(method, path, body),
  };
  return (
    <section className="mt-6 max-w-3xl">
      <div className="mb-2 flex items-center gap-3 px-1">
        <h2 className="font-semibold">Decisions</h2>
        <select
          aria-label="Card"
          value={card}
          onChange={(e) => setCard(e.target.value)}
          className="rounded-lg border border-border bg-surface px-2 py-1 text-sm"
        >
          <option value="">All cards</option>
          {decisionCards(decisions).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="mb-2 text-danger">{error}</p>}
      {list.error && (
        <p className="mb-2 text-danger">Could not load decisions: {(list.error as Error).message}</p>
      )}
      {rows.length === 0 && !list.isLoading && <p className="px-1 text-sm text-muted">No decisions yet.</p>}
      <ul className="flex flex-col gap-2">
        {rows.map(({ decision: d, state, canAccept, canSwap }) => (
          <li key={d.id} className="rounded-xl border border-border bg-surface p-3 text-sm">
            <p className="text-muted">
              {d.id} · {d.card} · <span className={STATE_TEXT[state]}>{state}</span> · confidence{" "}
              {d.confidence}
              {d.supersedes && ` · swaps ${d.supersedes}`}
              {d.supersededBy && ` · swapped for ${d.supersededBy}`}
              {d.swapCard && ` · ${d.swapCard}`}
            </p>
            <p className="mt-1">{d.question}</p>
            <p className="mt-1 font-semibold">{d.choice}</p>
            {d.rationale && <p className="mt-1 text-muted">{d.rationale}</p>}
            {d.sources.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-muted">
                {d.sources.map((s) => (
                  <li key={s} className="break-all">
                    {/^https?:\/\//.test(s) ? (
                      <a href={s} target="_blank" rel="noreferrer" className="underline hover:text-hover">
                        {s}
                      </a>
                    ) : (
                      s
                    )}
                  </li>
                ))}
              </ul>
            )}
            {(canAccept || canSwap) && (
              <div className="mt-2 flex gap-2">
                {canAccept && (
                  <button
                    type="button"
                    onClick={() => void run(() => acceptDecision(d.id, deps))}
                    className="rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
                  >
                    Accept
                  </button>
                )}
                {canSwap && (
                  <button
                    type="button"
                    onClick={() => void run(() => swapDecision(d, deps))}
                    className="rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
                  >
                    Swap
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
