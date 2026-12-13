import { type Card, displayCardRef, type InboxNotification } from "@boros/shared";

/** A place a notification leads to. */
export type NotificationLink =
  | { to: "digest" | "chat"; label: string; project: string }
  | { to: "fang"; label: string; project: string; session: string }
  | { to: "card"; label: string; project: string; card: string }
  | { to: "approvals" | "feast"; label: string };

export type NotificationAction = NotificationLink | { to: "retry"; project: string; card: string };

const CARD_ID = /(?<![\w/#-])(?:[A-Z][A-Z0-9]+-\d+|[a-z0-9][a-z0-9-]*#\d+|#\d+)(?![\w#])/;

const fangOf = (url: string | null): string | undefined => url?.match(/^\/p\/[^/]+\/fang\/([^/?#]+)/)?.[1];

/** The card a notification is about: named by its link, otherwise by its title. */
export function notificationCard(n: Pick<InboxNotification, "title" | "url">): string | null {
  return fangOf(n.url)?.match(CARD_ID)?.[0] ?? n.title.match(CARD_ID)?.[0] ?? null;
}

/**
 * What the user can do from a notification, the main action first. A card is offered only once the project's cards
 * show it exists; retrying only while it is blocked.
 */
export function notificationActions(
  n: Pick<InboxNotification, "kind" | "title" | "url" | "project">,
  cards: ReadonlyArray<Pick<Card, "id" | "status"> & { alias?: string | undefined }> = [],
  singleRepo = false,
): NotificationAction[] {
  const { project } = n;
  if (!project) {
    if (n.url === "/approvals") return [{ to: "approvals", label: "Open approvals" }];
    return n.url === "/feast" ? [{ to: "feast", label: "Open Feast" }] : [];
  }
  if (n.kind === "digest") return [{ to: "digest", label: "Open the digest", project }];
  const session = fangOf(n.url);
  const named = notificationCard(n);
  const card = named
    ? cards.find(
        (c) => c.id === named || c.alias === named || (named.startsWith("#") && c.id.endsWith(named)),
      )
    : undefined;
  const actions: NotificationAction[] = [
    session
      ? { to: "fang", label: "Open chat", project, session }
      : { to: "chat", label: "Open chat", project },
  ];
  if (card)
    actions.push({
      to: "card",
      label: `Open card ${displayCardRef(card.id, singleRepo)}`,
      project,
      card: card.id,
    });
  if (card?.status === "blocked") actions.push({ to: "retry", project, card: card.id });
  return actions;
}

export interface ReadDeps {
  request: (method: string, path: string) => Promise<unknown>;
  /** Show the notification as read where it is already loaded. */
  update: (id: string) => void;
}

export const notificationPath = (id: string): string => `/api/notifications/${encodeURIComponent(id)}`;

/** Opening a notification reads it; one already read sends nothing. */
export async function readNotification(
  n: Pick<InboxNotification, "id" | "read">,
  deps: ReadDeps,
): Promise<void> {
  if (n.read) return;
  await deps.request("POST", `${notificationPath(n.id)}/read`);
  deps.update(n.id);
}

/** The board's address may name a card to open. */
export function parseBoardSearch(raw: Record<string, unknown>): { card?: string } {
  const card = typeof raw.card === "string" ? raw.card.match(CARD_ID)?.[0] : undefined;
  return card && card === raw.card ? { card } : {};
}
