import type { DigestItem, RunSummary, RunTokens, ServerMessage, UnseenRun } from "@boros/shared";

/** Where the heart serves an ended run's summary. */
export function runSummaryPath(project: string, id: number): string {
  return `/api/projects/${encodeURIComponent(project)}/runs/${id}/summary`;
}

/** Marking a summary seen: it does not open by itself again, here or on another device. */
export function runSeenPath(project: string, id: number): string {
  return `/api/projects/${encodeURIComponent(project)}/runs/${id}/seen`;
}

export const UNSEEN_RUNS_PATH = "/api/runs/unseen";

export interface RunRef {
  project: string;
  id: number;
}

/** The run a link (a notification's url) leads to, `/p/<project>/runs/<id>`; null for any other link. */
export function runOfUrl(url: string | null | undefined): RunRef | null {
  const m = url?.match(/^\/p\/([^/?#]+)\/runs\/(\d+)$/);
  if (!m?.[1] || !m[2]) return null;
  const id = Number(m[2]);
  return id > 0 ? { project: decodeURIComponent(m[1]), id } : null;
}

/** A live message saying a run ended: the unseen summaries must be fetched again. */
export function isRunEnd(msg: ServerMessage): boolean {
  return msg.type === "notification" && (msg.event === "eat.finished" || msg.event === "lick.finished");
}

const key = (r: RunRef) => `${r.project}/${r.id}`;

/**
 * The summary to open by itself: the oldest unseen one the user did not close on this visit. None on a page that
 * already shows a summary or a notification (the Inbox's modal), so two dialogs never stack.
 */
export function pendingRun(
  unseen: readonly UnseenRun[],
  closed: ReadonlySet<string>,
  pathname: string,
): RunRef | null {
  if (/^\/inbox\/[^/]+/.test(pathname) || /^\/p\/[^/]+\/runs\//.test(pathname)) return null;
  const next = unseen.find((r) => !closed.has(key(r)));
  return next ? { project: next.project, id: next.id } : null;
}

/** Remember on this visit that the user closed a summary. */
export function closeRun(closed: ReadonlySet<string>, run: RunRef): Set<string> {
  return new Set([...closed, key(run)]);
}

/** One line of a summary: a card (or decision) and what to say about it, with the digest item to act on. */
export interface RunRow {
  key: string;
  card: string | null;
  text: string;
  detail: string | null;
  item: DigestItem | null;
}

export interface RunSection {
  key: string;
  heading: string;
  rows: RunRow[];
}

const OUTCOME: Record<RunSummary["interviewed"][number]["outcome"], string> = {
  promoted: "promoted",
  cancelled: "cancelled",
  backlog: "left in the backlog",
  gave_up: "gave up",
  other: "no longer exists",
};

/** Tokens in a short form: 950, 12.3k, 1.2M. */
export function tokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** The tokens a run used, as one line. */
export function tokensLine(t: RunTokens): string {
  const cost = t.costUsd === null ? "" : ` · $${t.costUsd.toFixed(2)}`;
  return `${tokenCount(t.total)} tokens (${tokenCount(t.input)} in, ${tokenCount(t.output)} out, ${tokenCount(t.cacheRead + t.cacheWrite)} cache)${cost}`;
}

export function runTitle(s: Pick<RunSummary, "project" | "kind">): string {
  return `${s.project}: ${s.kind === "eat" ? "eat" : "lick all"} summary`;
}

const decisionRows = (s: RunSummary): RunRow[] =>
  s.decisions.map((d) => ({
    key: d.id,
    card: d.card,
    text: `${d.id} · ${d.question}`,
    detail: `${d.choice} (confidence ${d.confidence}, ${d.door} door)`,
    item: d.item,
  }));

const createdRows = (s: RunSummary): RunRow[] =>
  s.created.map((c) => ({
    key: c.card,
    card: c.card,
    text: `${c.card} ${c.title}`,
    detail: `${c.kind === "fix" ? "fix" : "follow-up"}, ${c.status}`,
    item: null,
  }));

/** A summary's sections in its order; empty ones are left out. */
export function runSummarySections(s: RunSummary): RunSection[] {
  const sections: RunSection[] =
    s.kind === "eat"
      ? [
          {
            key: "merged",
            heading: "Merged",
            rows: s.merged.map((m) => ({
              key: m.card,
              card: m.card,
              text: `${m.card} ${m.title}`,
              detail: null,
              item: null,
            })),
          },
          {
            key: "blocked",
            heading: "Blocked",
            rows: s.blocked.map((b) => ({
              key: b.card,
              card: b.card,
              text: `${b.card} ${b.title}`,
              detail: `Cause: ${b.cause}\nboros: ${b.action}`,
              item: b.item,
            })),
          },
          { key: "created", heading: "Fix and follow-up cards created", rows: createdRows(s) },
          { key: "decisions", heading: "Decisions to audit", rows: decisionRows(s) },
          {
            key: "needs-you",
            heading: "Waiting for you",
            rows: s.needsYou.map((n) => ({
              key: n.card,
              card: n.card,
              text: `${n.card} ${n.title} (${n.status})`,
              detail: n.why,
              item: n.item,
            })),
          },
        ]
      : [
          {
            key: "interviewed",
            heading: "Interviewed",
            rows: s.interviewed.map((i) => ({
              key: i.card,
              card: i.card,
              text: `${i.card} ${i.title}`,
              detail: OUTCOME[i.outcome],
              item: null,
            })),
          },
          { key: "created", heading: "Cards created", rows: createdRows(s) },
          { key: "decisions", heading: "Judge decisions to audit", rows: decisionRows(s) },
          {
            key: "failures",
            heading: "Failures",
            rows: s.failures.map((f) => ({
              key: f.card,
              card: f.card,
              text: `${f.card} ${f.title}`,
              detail: f.why,
              item: f.item,
            })),
          },
          {
            key: "ready",
            heading: "Ready queue",
            rows: s.ready.map((r) => ({
              key: r.card,
              card: r.card,
              text: `${r.card} ${r.title}`,
              detail: null,
              item: null,
            })),
          },
        ];
  return sections.filter((x) => x.rows.length > 0);
}

/** The summary once an item was acted on: the digest acknowledged it, so nothing is left to do on that entry. */
export function withoutItem(s: RunSummary, itemId: number): RunSummary {
  const drop = <T extends { item: DigestItem | null }>(rows: T[]): T[] =>
    rows.map((r) => (r.item?.id === itemId ? { ...r, item: null } : r));
  return {
    ...s,
    decisions: drop(s.decisions),
    blocked: drop(s.blocked),
    needsYou: drop(s.needsYou),
    failures: drop(s.failures),
  };
}

export interface SeenDeps {
  request: (method: string, path: string) => Promise<unknown>;
  /** Change the summary already loaded. */
  update: (change: (s: RunSummary | undefined) => RunSummary | undefined) => void;
}

/** The user is looking at the summary: it counts as seen at once here, then on the heart; one seen sends nothing. */
export async function markRunSeen(s: RunSummary, deps: SeenDeps): Promise<void> {
  if (s.seen) return;
  deps.update((x) => x && { ...x, seen: true });
  await deps.request("POST", runSeenPath(s.project, s.id));
}
