import type { QueueEntryView, QueueRemoval } from "@boros/shared";
import { entryKey, removalLabel, stateLabel } from "../lib/approvals";
import { RiskChip } from "./RiskChip";

/** The merge queue: every queued card, any risk, in merge order with its live state, then recent removals. */
export function QueueList({ queue, removed }: { queue: QueueEntryView[]; removed: QueueRemoval[] }) {
  return (
    <div className="flex flex-col gap-3">
      {queue.length === 0 ? (
        <p className="text-muted">No card is queued to merge.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {queue.map((e, i) => (
            <li key={entryKey(e)} className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3">
              <span className="break-words">
                <span className="text-muted">{i + 1}.</span> <span className="font-semibold">{e.card}</span>{" "}
                {e.title} <span className="text-sm text-muted">({e.project})</span> <RiskChip risk={e.risk} />
                {e.critical && <span className="ml-1 text-sm text-warning">critical</span>}
              </span>
              <span className="text-sm text-muted">{stateLabel(e)}</span>
            </li>
          ))}
        </ol>
      )}
      {removed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-muted hover:text-hover transition-colors">
            Left the queue recently ({removed.length})
          </summary>
          <ul className="mt-2 flex flex-col gap-1 text-sm">
            {removed.map((r) => (
              <li key={`${r.project}/${r.card}/${r.at}`} className="break-words">
                <span className="font-semibold">{r.card}</span> {r.title}: {removalLabel(r)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
