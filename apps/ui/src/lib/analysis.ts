import {
  type AnalysisProposal,
  type AnalysisReport,
  type ProposalState,
  proposalKey,
  type ReviewState,
  type ServerMessage,
} from "@boros/shared";

/**
 * The analysis report in the chat (HEART-83): what each finding says, each proposal's label and state with what
 * Apply and Skip it allows (ADR 0111), and the measured cost shown before a new analysis starts. Nothing here
 * estimates a cost.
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
  // lick all without a lane is the near-term one: both are named, so two proposals never read the same.
  const lane = typeof r.lane === "string" ? ` ${r.lane}` : r.command === "lick_all" ? " near-term" : "";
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

/** The label of every proposal of a report, by finding and proposal: distinct, so the user knows which one acts. */
export function proposalLabels(report: AnalysisReport): string[][] {
  const lines = report.findings.map((f) => f.proposals.map((p) => proposalLine(p)));
  const seen = new Map<string, number>();
  for (const line of lines.flat()) seen.set(line, (seen.get(line) ?? 0) + 1);
  return lines.map((row, i) =>
    row.map((line, k) =>
      (seen.get(line) ?? 0) > 1 ? `${line} (finding ${i + 1}, proposal ${k + 1})` : line,
    ),
  );
}

/** The state of one proposal of a review (ADR 0111); pending when the heart recorded nothing. */
export function stateOf(
  review: ReviewState,
  finding: number,
  proposal: number,
): { state: ProposalState; reason?: string } {
  const known = review.proposals?.[proposalKey(finding, proposal)];
  if (known) return known;
  // A review saved before proposals had states only lists the findings applied or skipped as a whole.
  if (review.applied.includes(finding)) return { state: "applied" };
  if (review.skipped.includes(finding)) return { state: "skipped" };
  return { state: "pending" };
}

/** What a proposal in this state allows: Apply runs a pending or failed one (failed retries), Skip the same. */
export function allowed(state: ProposalState): { apply: boolean; skip: boolean } {
  const open = state === "pending" || state === "failed";
  return { apply: open, skip: open };
}

/** The state as the report words it, with the reason a failed one has. */
export function stateText(status: { state: ProposalState; reason?: string }): string {
  const name = status.state === "waiting_confirmation" ? "waiting for your confirmation" : status.state;
  return status.reason ? `${name}: ${status.reason}` : name;
}
