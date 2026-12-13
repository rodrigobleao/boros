/*
 * Card ids written in a message become links to the card. Only ids of cards that exist are linked, and never inside
 * code, an existing link, an address, a branch or a file name.
 */

import type { Inline } from "./markdown";

export type CardSegment = { type: "text"; text: string } | { type: "card"; id: string };

export type LinkedInline =
  | CardSegment
  | Extract<Inline, { type: "code" | "link" }>
  | { type: "strong" | "em"; children: LinkedInline[] };

/*
 * What is never linked: a fenced block (closed or not), a code span and a web address. The markdown reader already
 * sets code apart; this covers text shown as typed.
 */
const SKIP =
  /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1|(?![\s\S]))|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)|https?:\/\/\S+/gm;
// An old `AREA-N` id, `repo#12`, or a bare `#12` (how a single-repo project's cards read, boros#265).
const CARD_ID =
  /(?<![\p{L}\p{N}_/.#-])(?:[A-Z][A-Z0-9]*-\d+|[a-z0-9][a-z0-9-]*#\d+|#\d+)(?![\p{L}\p{N}_]|[-./][\p{L}\p{N}_])/gu;

export function splitCardIds(text: string, exists: (id: string) => boolean): CardSegment[] {
  const skipped = [...text.matchAll(SKIP)].map((m) => [m.index, m.index + m[0].length] as const);
  const out: CardSegment[] = [];
  let done = 0;
  for (const m of text.matchAll(CARD_ID)) {
    const [id] = m;
    if (!exists(id) || skipped.some(([from, to]) => m.index >= from && m.index < to)) continue;
    if (m.index > done) out.push({ type: "text", text: text.slice(done, m.index) });
    out.push({ type: "card", id });
    done = m.index + id.length;
  }
  if (done < text.length) out.push({ type: "text", text: text.slice(done) });
  return out;
}

export function linkCardIds(nodes: Inline[], exists: (id: string) => boolean): LinkedInline[] {
  return nodes.flatMap((node): LinkedInline[] => {
    if (node.type === "text") return splitCardIds(node.text, exists);
    if (node.type === "strong" || node.type === "em")
      return [{ type: node.type, children: linkCardIds(node.children, exists) }];
    return [node];
  });
}

/** A card's id as the project shows it: `#12` in a single-repo project, `repo#12` otherwise; an old id as is. */
export { displayCardRef as shownCardRef } from "@boros/shared";

/** Where the board shows the card: what the link opens in a new tab. */
export function cardHref(project: string, id: string): string {
  return `/p/${encodeURIComponent(project)}/board?card=${encodeURIComponent(id)}`;
}

/** A plain click opens the card over the page; a modified one is the browser's. */
export function followCardLink(
  event: {
    button: number;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    preventDefault: () => void;
  },
  open: () => void,
): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}

export interface Opener {
  isConnected: boolean;
  focus: (options: { preventScroll: boolean }) => void;
}

export interface SelectedCard {
  id: string;
  /** The page it was opened on: it does not follow the user to another one. */
  path: string;
  opener: Opener | null;
}

/** Focus goes back to the link without moving the page, so it stays where the user was reading. */
export function focusBack(opener: Opener | null): void {
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}

/** The card opened from a link, if any. */
export class CardSelection {
  private selected: SelectedCard | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): SelectedCard | null => this.selected;

  open(id: string, path: string, opener: Opener | null): void {
    this.set({ id, path, opener });
  }

  close(): void {
    if (this.selected) this.set(null);
  }

  private set(selected: SelectedCard | null): void {
    this.selected = selected;
    for (const listener of this.listeners) listener();
  }
}
