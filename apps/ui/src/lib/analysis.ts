import type { AnalysisProposal, ServerMessage } from "@boros/shared";

/**
 * The analysis report in the chat (HEART-83): what each finding says, read-only, and the measured
 * cost shown before a new analysis starts. Nothing here estimates a cost.
 */

/** What `GET /api/projects/:slug/analyses/:type/last` answers: the heart's measurement of the last finished one. */
export interface LastAnalysis {
  last: { costUsd: number; tokens: number | null; at: string } | null;
}

/** The line shown before an analysis starts: the measured cost of the last one of its type, never an estimate. */
export function lastCostLine(type: string, answer: LastAnalysis | null | undefined): string {
  if (!answer) return `The cost of the last ${type} analysis is not loaded yet.`;
  const last = answer.last;
  if (!last) return `No ${type} analysis has finished yet, so there is no measured cost to show.`;
  const tokens = last.tokens === null ? "tokens not reported by its runtime" : `${last.tokens} tokens`;
  return `The last ${type} analysis cost $${last.costUsd.toFixed(2)} (${tokens}), measured when it ended at ${last.at}.`;
}

/** Whether an analysis may start: its type list and the last measured cost were read, and no start is running. */
export function canStart(state: { typesLoaded: boolean; costLoaded: boolean; pending: boolean }): boolean {
  return state.typesLoaded && state.costLoaded && !state.pending;
}

/** Whether a message from the heart says this chat's report changed, so its messages are read again. */
export function reviewChanged(msg: ServerMessage, chatId: string): boolean {
  return msg.type === "review.updated" && msg.sessionId === chatId;
}

/** One entry of a set_priority proposal: the card, its priority and its rank when it has one. */
function priorityEntry(e: unknown): string {
  const r = e !== null && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const rank = r.rank === undefined ? "" : ` rank ${JSON.stringify(r.rank)}`;
  return `${String(r.card)} ${String(r.priority)}${rank}`;
}

/** The fields an update_card proposal changes, each with its new value. */
function changesText(changes: object): string {
  return `(${Object.entries(changes)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ")})`;
}

/** One line for a proposal: its action, the card it concerns and why. */
export function proposalLine(p: AnalysisProposal): string {
  const r = p as unknown as Record<string, unknown>;
  const base = String(r.action ?? "action");
  // A command proposal names the command, so `eat` and `bask` are never both `run_command`.
  const lane = typeof r.lane === "string" ? ` ${r.lane}` : "";
  const action =
    base === "run_command" && typeof r.command === "string" ? `run_command ${r.command}${lane}` : base;
  const card =
    typeof r.card === "string"
      ? ` ${r.card}`
      : Array.isArray(r.cards)
        ? ` ${r.cards.map(priorityEntry).join(", ")}`
        : "";
  const changes = r.changes !== null && typeof r.changes === "object" ? ` ${changesText(r.changes)}` : "";
  const reason = typeof r.reason === "string" ? `: ${r.reason}` : "";
  return `${action}${card}${changes}${reason}`;
}
