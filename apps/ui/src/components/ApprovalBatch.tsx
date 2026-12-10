import type { ApprovalTrain, DropTo, QueueEntryView } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import {
  approveLabel,
  type BatchChoice,
  batchRequest,
  drop,
  emptyChoice,
  entryKey,
  isKept,
  keep,
  TRAIN_KEY,
  TRAIN_PATH,
  TRAIN_REFRESH_MS,
} from "../lib/approvals";
import { RiskChip } from "./RiskChip";

/** The Approvals page's data: cards waiting for the user and the merge queue, for every project. */
export function useTrain() {
  return useQuery({
    queryKey: TRAIN_KEY,
    queryFn: () => api<ApprovalTrain>("GET", TRAIN_PATH),
    refetchInterval: TRAIN_REFRESH_MS,
  });
}

function WaitingRow({
  entry,
  choice,
  setChoice,
}: {
  entry: QueueEntryView;
  choice: BatchChoice;
  setChoice: (c: BatchChoice) => void;
}) {
  const key = entryKey(entry);
  const kept = isKept(choice, key);
  const dropped = choice.dropped[key];
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words">
          <span className="font-semibold">{entry.card}</span> {entry.title}{" "}
          <span className="text-sm text-muted">({entry.project})</span> <RiskChip risk={entry.risk} />
        </span>
        {entry.pr && (
          <a href={entry.pr.url} className="text-sm text-accent underline hover:text-hover transition-colors">
            PR #{entry.pr.number}
          </a>
        )}
        <fieldset className="flex gap-1" aria-label={`Keep or drop ${entry.card}`}>
          <button
            type="button"
            aria-pressed={kept}
            onClick={() => setChoice(keep(choice, key))}
            className={`rounded-lg px-3 py-1 text-sm transition-colors hover:text-hover ${kept ? "bg-accent text-on-accent" : "border border-border"}`}
          >
            Keep
          </button>
          <button
            type="button"
            aria-pressed={!kept}
            onClick={() => setChoice(drop(choice, key))}
            className={`rounded-lg px-3 py-1 text-sm transition-colors hover:text-hover ${kept ? "border border-border" : "bg-warning text-on-warning"}`}
          >
            Drop
          </button>
        </fieldset>
      </div>
      {dropped && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label={`Where ${entry.card} goes`}
            value={dropped.to}
            onChange={(e) => setChoice(drop(choice, key, e.target.value as DropTo, dropped.reason))}
            className="rounded-lg border border-border bg-input px-2 py-1"
          >
            <option value="ready">Back to Ready</option>
            <option value="cancelled">Cancel it</option>
          </select>
          <input
            aria-label={`Why ${entry.card} is dropped`}
            placeholder="Reason (optional)"
            value={dropped.reason}
            onChange={(e) => setChoice(drop(choice, key, dropped.to, e.target.value))}
            className="min-w-0 flex-1 rounded-lg border border-border bg-input px-2 py-1"
          />
        </div>
      )}
    </li>
  );
}

/**
 * Cards waiting for the user's approval, each kept or dropped, and one button that approves every kept card with a
 * single Face ID / Touch ID confirmation (FIX-57).
 */
export function ApprovalBatch({ waiting, onDone }: { waiting: QueueEntryView[]; onDone?: () => void }) {
  const qc = useQueryClient();
  const [choice, setChoice] = useState<BatchChoice>(emptyChoice);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (waiting.length === 0) return <p className="text-muted">No card waits for your approval.</p>;
  return (
    <div className="flex flex-col gap-3">
      {error && <p className="text-danger">{error}</p>}
      <ul className="flex flex-col gap-2">
        {waiting.map((e) => (
          <WaitingRow key={entryKey(e)} entry={e} choice={choice} setChoice={setChoice} />
        ))}
      </ul>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api("POST", "/api/train/approve", batchRequest(waiting, choice));
            setChoice(emptyChoice());
            await Promise.all([
              qc.invalidateQueries({ queryKey: TRAIN_KEY }),
              qc.invalidateQueries({ queryKey: ["state"] }),
            ]);
            onDone?.();
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
        className="w-full rounded-xl bg-warning py-3 font-semibold text-on-warning hover:bg-accent-hover transition-colors disabled:opacity-60"
      >
        {approveLabel(waiting, choice)}
      </button>
    </div>
  );
}
