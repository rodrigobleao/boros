import type { DigestSweep, SweepLedgerItem, SweepMetrics } from "@boros/shared";

/** What acting on a sweep item needs from the page: asking the user and calling the heart. */
export interface SweepDeps {
  confirm: (question: string) => boolean;
  /** Asks for text; null when the user cancels. */
  prompt: (question: string) => string | null;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
}

/** Where the heart promotes or drops a sweep item. */
export function sweepItemPath(project: string, item: number, verb: "promote" | "drop"): string {
  return `/api/projects/${encodeURIComponent(project)}/sweep/${item}/${verb}`;
}

/** The longest drop reason the heart takes. */
export const MAX_DROP_REASON = 500;

/**
 * Promote (after a confirmation) or drop (with a reason the user writes) a sweep item; both are undo log entries the
 * digest lists. Resolves with the heart's reply, or null when the user cancels; rejects with the heart's error.
 */
export async function actOnSweepItem(
  project: string,
  item: Pick<SweepLedgerItem, "id" | "title">,
  verb: "promote" | "drop",
  deps: SweepDeps,
): Promise<string | null> {
  if (verb === "promote") {
    if (!deps.confirm(`Promote sweep #${item.id} (${item.title}) to a card of its own?`)) return null;
    return replyOf(await deps.request("POST", sweepItemPath(project, item.id, "promote"), {}));
  }
  const reason = deps
    .prompt(`Drop sweep #${item.id} (${item.title})? Why is it no longer worth fixing?`)
    ?.trim();
  if (!reason) return null;
  return replyOf(
    await deps.request("POST", sweepItemPath(project, item.id, "drop"), {
      reason: reason.slice(0, MAX_DROP_REASON),
    }),
  );
}

function replyOf(answer: unknown): string {
  return typeof answer === "object" &&
    answer !== null &&
    "reply" in answer &&
    typeof answer.reply === "string"
    ? answer.reply
    : "";
}

/** A ratio with one decimal, or a dash when there is nothing to divide by. */
function ratio(n: number | null): string {
  return n === null ? "–" : String(Math.round(n * 10) / 10);
}

/** The sweep metrics as labelled values, in the order the digest shows them. */
export function sweepMetricRows(m: SweepMetrics): Array<{ label: string; value: string; hint: string }> {
  return [
    {
      label: "Findings per merged card",
      value: ratio(m.findingsPerMergedCard),
      hint: `${m.findings} finding${m.findings === 1 ? "" : "s"}, ${m.merged} merged card${m.merged === 1 ? "" : "s"} in the last 7 days`,
    },
    {
      label: "Items per sweep",
      value: ratio(m.itemsPerSweep),
      hint: `${m.sweptItems} item${m.sweptItems === 1 ? "" : "s"} over ${m.sweeps} sweep${m.sweeps === 1 ? "" : "s"}`,
    },
    {
      label: "Obsolete share",
      value: m.obsoleteShare === null ? "–" : `${Math.round(m.obsoleteShare * 100)}%`,
      hint: `${m.obsolete} of ${m.ended} ended item${m.ended === 1 ? "" : "s"}`,
    },
  ];
}

/** Whether the digest shows its sweep section: an open item, or any activity the metrics count. */
export function showSweep(sweep: DigestSweep | undefined): sweep is DigestSweep {
  if (!sweep) return false;
  const m = sweep.metrics;
  return sweep.open.length > 0 || m.findings > 0 || m.sweeps > 0 || m.ended > 0;
}
