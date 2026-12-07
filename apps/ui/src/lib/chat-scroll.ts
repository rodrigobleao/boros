import type { ChatMessage } from "@boros/shared";

/*
 * Whether the chat follows new messages: it does while the user is at its end, and otherwise stays where it is and
 * counts what arrived, for the jump button.
 */

/** A timeline entry as far as scrolling cares: who it is from; `local` is a message the user has just sent. */
export interface Arrival {
  key: string;
  from: ChatMessage["role"] | "local";
}

export interface ScrollState {
  chat: string | undefined;
  /** Keys already on screen; null until the chat's messages have loaded. */
  seen: ReadonlySet<string> | null;
  unseen: number;
}

export const START: ScrollState = { chat: undefined, seen: null, unseen: 0 };

/** How close to the end still counts as being there: rounding, and the list's own padding. */
const END_SLACK_PX = 48;

export interface Box {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export const distanceFromEnd = (box: Box): number => box.scrollHeight - box.scrollTop - box.clientHeight;

export const isAtEnd = (box: Box): boolean => distanceFromEnd(box) <= END_SLACK_PX;

/** What to do when the timeline changes. `atEnd` is where the user was before the change. */
export function onTimeline(
  state: ScrollState,
  next: { chat: string | undefined; loaded: boolean; items: Arrival[]; atEnd: boolean },
): { state: ScrollState; scroll: boolean } {
  const { chat, loaded, items, atEnd } = next;
  const seen = loaded ? new Set(items.map((i) => i.key)) : null;
  const follow = { state: { chat, seen, unseen: 0 }, scroll: true };
  const before = state.chat === chat ? state.seen : null;
  if (!before) return follow;
  const fresh = items.filter((i) => !before.has(i.key));
  if (atEnd || fresh.some((i) => i.from === "local")) return follow;
  // Tool calls are folded away, and a stored user message is the user's own.
  const arrived = fresh.filter((i) => i.from === "assistant" || i.from === "system").length;
  return { state: { chat, seen, unseen: state.unseen + arrived }, scroll: false };
}

export const jumped = (state: ScrollState): ScrollState =>
  state.unseen === 0 ? state : { ...state, unseen: 0 };

export const onScroll = (state: ScrollState, atEnd: boolean): ScrollState => (atEnd ? jumped(state) : state);

export const jumpLabel = (state: ScrollState): string | null =>
  state.unseen > 0 ? `Jump to latest (${state.unseen})` : null;
