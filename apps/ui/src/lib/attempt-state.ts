import type { AttemptState, CardAttempt, SessionKind } from "@boros/shared";

/** How a card's attempt state shows on the board and in the card modal (HEART-124). */
export interface AttemptView {
  label: string;
  /** A sentence for a tooltip or a screen reader: what the agent does and whether anyone needs to act. */
  detail: string;
  /** Text colour, from the scheme's status roles. */
  className: string;
  /** The dot shown before the label. */
  dot: string;
}

const WHO: Record<SessionKind, string> = {
  fang: "The fang",
  chew: "The reviewer",
  judge: "The judge",
  rescue: "The rescue",
  head: "The interview",
  global: "The head",
  research: "The research",
};

/** Sessions whose wait between turns is for the user's answer; other agents wait for boros's next turn. */
const ASKS_USER: ReadonlySet<SessionKind> = new Set<SessionKind>(["head", "rescue", "global"]);

const RUNNING = { className: "text-status-running", dot: "bg-status-running" };
const IDLE = { className: "text-status-idle", dot: "bg-status-idle" };

/** The view of an attempt state; `kind` is the session it was read from. */
export function attemptView(state: AttemptState, kind: SessionKind): AttemptView {
  const who = WHO[kind];
  switch (state) {
    case "working":
      return { label: "working", detail: `${who} is working.`, ...RUNNING };
    case "running-tool":
      return { label: "running a tool", detail: `${who} is running a command or tool.`, ...RUNNING };
    case "waiting-model":
      return { label: "thinking", detail: `${who} waits for its model's answer.`, ...RUNNING };
    case "waiting-quota":
      return {
        label: "waiting for quota",
        detail: `${who} waits for its quota window to reset; the wait never counts as a stall.`,
        ...IDLE,
      };
    case "waiting-network":
      return {
        label: "waiting for the network",
        detail: `${who} waits for the network to come back; the wait never counts as a stall.`,
        ...IDLE,
      };
    case "waiting-user":
      return ASKS_USER.has(kind)
        ? {
            label: "waiting for you",
            detail: `${who} waits for your answer.`,
            className: "text-status-attention",
            dot: "bg-status-attention",
          }
        : { label: "between turns", detail: `${who} waits for boros's next turn.`, ...IDLE };
    case "stalled":
      return {
        label: "stalled",
        detail: `${who} made no progress for too long: the supervision nudges, restarts or escalates it.`,
        className: "text-status-blocked",
        dot: "bg-status-blocked",
      };
  }
}

/** The view of a card's attempt, or null when the card has no supervised attempt now. */
export function cardAttemptView(
  attempts: readonly CardAttempt[] | undefined,
  cardId: string,
): AttemptView | null {
  const a = attempts?.find((x) => x.cardId === cardId);
  return a ? attemptView(a.state, a.kind) : null;
}
