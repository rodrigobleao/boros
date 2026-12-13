import {
  type CardStatus,
  CardTimeline,
  type PhaseTokens,
  type ServerMessage,
  type TimelinePhase,
} from "@boros/shared";
import { costText, durationText } from "./usage";

/** The bar's colour role per working status (tokens.css); a waiting phase is always the idle grey. */
const WORKING_COLOUR: Partial<Record<CardStatus, string>> = {
  in_progress: "bg-status-running",
  review: "bg-status-review",
  merging: "bg-status-done",
  needs_decision: "bg-status-attention",
  blocked: "bg-status-blocked",
};
const FALLBACK_WORKING = "bg-status-ready";
const WAITING_COLOUR = "bg-status-idle opacity-40";

export interface Segment {
  key: string;
  phase: TimelinePhase;
  attempt: number;
  /** Percent of the bar. */
  widthPct: number;
  durationMs: number;
  className: string;
  open: boolean;
}

/** A phase's length: fixed once it ended, growing with `now` while open. */
export function phaseMs(phase: Pick<TimelinePhase, "start" | "end" | "durationMs">, now: number): number {
  if (phase.end !== null) return phase.durationMs;
  return Math.max(phase.durationMs, now - Date.parse(phase.start));
}

export const loadedTimeline = (data: unknown) => CardTimeline.parse(data);

/** One segment per phase, sized by duration. */
export function layoutSegments(timeline: CardTimeline, now: number): Segment[] {
  const flat = timeline.attempts.flatMap((a) => a.phases.map((phase) => ({ phase, attempt: a.attempt })));
  const lengths = flat.map((f) => phaseMs(f.phase, now));
  const total = lengths.reduce((a, b) => a + b, 0);
  return flat.map((f, i) => ({
    key: `${f.attempt}-${f.phase.start}-${f.phase.status}`,
    phase: f.phase,
    attempt: f.attempt,
    durationMs: lengths[i] ?? 0,
    widthPct: total === 0 ? 100 / flat.length : ((lengths[i] ?? 0) / total) * 100,
    className:
      f.phase.kind === "waiting" ? WAITING_COLOUR : (WORKING_COLOUR[f.phase.status] ?? FALLBACK_WORKING),
    open: f.phase.end === null,
  }));
}

export interface AttemptGroup {
  attempt: number;
  rows: Array<{
    key: string;
    label: string;
    duration: string;
    ai: string;
    tokens: string;
    cost: string;
    approximate: boolean;
  }>;
}

const nf = new Intl.NumberFormat("en");

export const tokensText = (t: PhaseTokens): string =>
  `in ${nf.format(t.input)} · out ${nf.format(t.output)} · cache read ${nf.format(t.cacheRead)} · cache write ${nf.format(t.cacheWrite)}`;

/** Time as the timeline shows it: seconds under a minute, then the usual units. */
export function timeText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : durationText(ms);
}

const aiText = (p: TimelinePhase): string => [p.runtime, p.model].filter(Boolean).join(" / ") || "–";

/** The list below the bar: grouped by attempt, in time order. */
export function groupRows(timeline: CardTimeline, now: number): AttemptGroup[] {
  return timeline.attempts.map((a) => ({
    attempt: a.attempt,
    rows: a.phases.map((p) => ({
      key: `${a.attempt}-${p.start}-${p.status}`,
      label: p.status.replace("_", " "),
      duration: timeText(phaseMs(p, now)),
      ai: aiText(p),
      tokens: tokensText(p.tokens),
      cost: costText(p.costUsd),
      approximate: p.backfilled,
    })),
  }));
}

/** The card's totals; the open phase has run on since the reading, so its time is added. */
export function totalsView(timeline: CardTimeline, loadedAt: number, now: number) {
  const t = timeline.totals;
  const grown = timeline.attempts
    .flatMap((a) => a.phases)
    .filter((p) => p.end === null)
    .reduce(
      (acc, p) => {
        const extra = Math.max(0, now - Math.max(loadedAt, Date.parse(p.start)));
        acc[p.kind] += extra;
        return acc;
      },
      { working: 0, waiting: 0 },
    );
  return [
    { label: "Total time", value: timeText(t.durationMs + grown.working + grown.waiting) },
    { label: "Working", value: timeText(t.workingMs + grown.working) },
    { label: "Waiting", value: timeText(t.waitingMs + grown.waiting) },
    { label: "Tokens", value: tokensText(t.tokens) },
    { label: "Cost", value: costText(t.costUsd) },
  ];
}

export const hasOpenPhase = (timeline: CardTimeline): boolean =>
  timeline.attempts.some((a) => a.phases.some((p) => p.end === null));

/** Whether a push from the heart means this card's timeline changed. */
export function reloadsTimeline(msg: ServerMessage, project: string, id: string): boolean {
  return msg.type === "card.updated" && msg.project === project && msg.cardId === id;
}

export type TimelineLoad =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "loaded"; timeline: CardTimeline; loadedAt: number };

/** Loads the timeline into a state; never throws. */
export async function loadTimeline(
  request: (method: string, path: string) => Promise<unknown>,
  project: string,
  id: string,
  now: () => number = Date.now,
): Promise<TimelineLoad> {
  try {
    const timeline = loadedTimeline(
      await request("GET", `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(id)}/timeline`),
    );
    return { state: "loaded", timeline, loadedAt: now() };
  } catch (e) {
    return { state: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
