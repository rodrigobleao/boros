import type { CardAttempt, CardStatus, SessionInfo, UsageSnapshot, UsageWindow } from "@boros/shared";

/** The text colour of each card state, from the scheme's status roles (src/themes). */
export const STATUS_TEXT: Record<CardStatus, string> = {
  backlog: "text-status-idle",
  ready: "text-status-ready",
  in_progress: "text-status-running",
  review: "text-status-review",
  needs_decision: "text-status-attention",
  awaiting_approval: "text-status-attention",
  merging: "text-status-review",
  blocked: "text-status-blocked",
  done: "text-status-done",
  cancelled: "text-status-idle",
};

/** The dot shown before each card state. */
export const STATUS_DOT: Record<CardStatus, string> = {
  backlog: "bg-status-idle",
  ready: "bg-status-ready",
  in_progress: "bg-status-running",
  review: "bg-status-review",
  needs_decision: "bg-status-attention",
  awaiting_approval: "bg-status-attention",
  merging: "bg-status-review",
  blocked: "bg-status-blocked",
  done: "bg-status-done",
  cancelled: "bg-status-idle",
};

/**
 * What an agent in the sidebar is doing. "working" shows only while a turn runs: an idle agent is not a request for
 * the user (a fang is idle while its card is reviewed, waits for CI or merges), and only its card's state says whether
 * the user is needed. A session of a card already done or cancelled is finished, whatever its row says. While its card
 * is in review, a fang is either fixing the review's findings (it runs), waiting for a reviewer that is running, or
 * waiting for checks and the merge (no reviewer runs).
 */
export function agentState(
  session: { kind: string; state: string },
  card: CardStatus | undefined,
  reviewerRunning = false,
): { label: string; className: string } {
  if (session.state === "ended") return { label: "ended", className: "text-status-idle" };
  if (session.state === "basked") return { label: "basking", className: "text-status-idle" };
  if (card === "done" || card === "cancelled") return { label: "finished", className: "text-status-idle" };
  if (session.kind === "chew") return { label: "reviewing", className: "text-status-review" };
  if (session.kind === "rescue")
    return session.state === "waiting_user"
      ? { label: "your turn", className: "text-status-attention" }
      : { label: "rescue", className: "text-status-blocked" };
  if (card === "needs_decision") return { label: "needs you", className: "text-status-attention" };
  if (card === "awaiting_approval") return { label: "needs approval", className: "text-status-attention" };
  if (card === "merging") return { label: "merging", className: "text-status-review" };
  if (card === "review") {
    if (session.state === "running") return { label: "fixing review", className: "text-status-running" };
    return reviewerRunning
      ? { label: "being reviewed", className: "text-status-review" }
      : { label: "checks and merge", className: "text-status-review" };
  }
  if (card === "blocked") return { label: "blocked", className: "text-status-blocked" };
  if (session.state === "running") return { label: "working", className: "text-status-running" };
  return { label: "between turns", className: "text-status-idle" };
}

/** The kinds of session that work on a card or on a task of boros's own; chats are listed apart. */
const WORK_KINDS: ReadonlySet<string> = new Set(["fang", "chew", "rescue", "research", "judge"]);

/** The board's two running columns, "In progress" and "In review": the cards the sidebar shows a line for. */
const RUNNING_COLUMNS: ReadonlySet<CardStatus> = new Set<CardStatus>(["in_progress", "review"]);

/** A card in the sidebar: one line with the card's real phase; its other sessions are reachable from it. */
export interface CardLine {
  cardId: string;
  title: string;
  /** The session the line opens. */
  session: SessionInfo | null;
  /** The card's other open sessions, newest first. */
  older: SessionInfo[];
  phase: { label: string; className: string };
}

/** A session of boros's own without a card (grooming, analysis, planning, postmortem). */
export interface TaskLine {
  session: SessionInfo;
  name: string;
  startedAt: string;
}

/** The plain name of a session that has no card. */
export function taskName(title: string): string {
  if (/post-?mortem/i.test(title)) return "Postmortem";
  if (/groom/i.test(title)) return "Grooming";
  if (/analy[sz]/i.test(title)) return "Analysis";
  if (/plan/i.test(title)) return "Planning";
  return title.trim() === "" ? "Background task" : title.trim();
}

/** "14:05" in the machine's own zone. */
export function localTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * When the quota of `runtime` comes back: the latest reset among its windows that are used up, else its session
 * window's, never another runtime's. Null when the reading says nothing.
 */
export function quotaResetOf(
  usage: ReadonlyArray<Pick<UsageSnapshot, "runtime" | "session" | "weekly">>,
  runtime: string,
  now: number = Date.now(),
): string | null {
  const own = usage.find((u) => u.runtime === runtime);
  if (!own) return null;
  const future = (w: UsageWindow) =>
    w.resetsAt !== null && new Date(w.resetsAt).getTime() > now ? w.resetsAt : null;
  const used = [own.session, own.weekly]
    .filter((w) => w.usedPct !== null && w.usedPct >= 100)
    .map(future)
    .filter((r): r is string => r !== null)
    .sort();
  return used.at(-1) ?? future(own.session);
}

const newestFirst = (a: SessionInfo, b: SessionInfo): number => b.startedAt.localeCompare(a.startedAt);

/** The phase of a card with these open sessions, in the order of what the user can act on. */
function phaseOf(
  card: CardStatus,
  open: SessionInfo[],
  attempt: CardAttempt | undefined,
  quotaResetsAt: ((runtime: string) => string | null) | undefined,
): { phase: CardLine["phase"]; lead: SessionInfo | null } {
  const rescue = open.find((s) => s.kind === "rescue");
  const reviewer = open.find((s) => s.kind === "chew" && s.state === "running");
  const fang = open.find((s) => s.kind === "fang");
  const lead = rescue ?? reviewer ?? fang ?? open[0] ?? null;
  if (attempt?.state === "waiting-quota") {
    const resets = lead ? (quotaResetsAt?.(lead.runtime) ?? null) : null;
    return {
      phase: {
        label: resets ? `paused for quota until ${localTime(resets)}` : "paused for quota",
        className: "text-status-idle",
      },
      lead,
    };
  }
  if (rescue)
    return {
      phase:
        rescue.state === "waiting_user"
          ? { label: "waiting for an answer", className: "text-status-attention" }
          : { label: "rescue", className: "text-status-blocked" },
      lead,
    };
  if (reviewer) return { phase: { label: "being reviewed", className: "text-status-review" }, lead };
  if (card === "review") {
    return {
      phase:
        fang?.state === "running"
          ? { label: "fixing review", className: "text-status-running" }
          : { label: "CI and merge", className: "text-status-review" },
      lead,
    };
  }
  if (!fang) return { phase: { label: "starting", className: "text-status-idle" }, lead };
  return {
    phase:
      fang.state === "running"
        ? { label: "writing", className: "text-status-running" }
        : fang.state === "waiting_user"
          ? { label: "between turns", className: "text-status-idle" }
          : agentState(fang, card),
    lead,
  };
}

/**
 * What the sidebar lists, from the same data as the board. One line per card in "In progress" or "In
 * review" (a card with no open session still has its line), naming its real phase; the card's other sessions hang
 * from that line instead of being listed beside it. A session with no card goes under boros tasks with a plain name,
 * never as a fang. Cards in any other column, and sessions of finished cards, have no line.
 */
export function sidebarActivity(
  sessions: readonly SessionInfo[],
  cards: ReadonlyArray<{ id: string; title: string; status: CardStatus }>,
  context: {
    attempts?: readonly CardAttempt[];
    /** When the quota of a runtime comes back, or null when unknown. */
    quotaResetsAt?: (runtime: string) => string | null;
  } = {},
): { cards: CardLine[]; tasks: TaskLine[] } {
  const open = sessions.filter((s) => WORK_KINDS.has(s.kind) && s.state !== "ended");
  const lines: CardLine[] = [];
  for (const card of cards) {
    if (!RUNNING_COLUMNS.has(card.status)) continue;
    const mine = open.filter((s) => s.cardId === card.id).sort(newestFirst);
    const attempt = context.attempts?.find((a) => a.cardId === card.id);
    const { phase, lead } = phaseOf(card.status, mine, attempt, context.quotaResetsAt);
    lines.push({
      cardId: card.id,
      title: mine.find((s) => s.kind === "fang")?.title ?? card.title,
      session: lead,
      older: mine.filter((s) => s !== lead),
      phase,
    });
  }
  const tasks = open
    .filter((s) => s.cardId === null)
    .sort(newestFirst)
    .map((s) => ({ session: s, name: taskName(s.title), startedAt: s.startedAt }));
  return { cards: lines, tasks };
}
