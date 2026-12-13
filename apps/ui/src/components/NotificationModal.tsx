import type { InboxNotification } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { retryBlocked } from "../lib/board-actions";
import { useBoardView, useOptimisticBoard } from "../lib/board-react";
import { decisionsPath } from "../lib/decisions";
import { useCards } from "../lib/hooks";
import { type InboxPages, type InboxSearch, markReadInPages } from "../lib/inbox";
import {
  type NotificationLink,
  notificationActions,
  notificationPath,
  readNotification,
} from "../lib/notification";
import { useSingleRepo } from "../lib/project";
import { BoardNotices } from "./CardDetails";
import { CardLinks, CardText } from "./CardLink";
import { INBOX_HEADING, inboxItemId } from "./Inbox";
import { Modal } from "./Modal";

const LINK = "text-link underline hover:text-hover transition-colors";
const BUTTON =
  "rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors";

function Target({ link, className }: { link: NotificationLink; className: string }) {
  switch (link.to) {
    case "digest":
      return (
        <Link {...decisionsPath(link.project)} className={className}>
          {link.label}
        </Link>
      );
    case "chat":
      return (
        <Link to="/p/$project" params={{ project: link.project }} className={className}>
          {link.label}
        </Link>
      );
    case "fang":
      return (
        <Link
          to="/p/$project/fang/$session"
          params={{ project: link.project, session: link.session }}
          className={className}
        >
          {link.label}
        </Link>
      );
    case "card":
      return (
        <Link
          to="/p/$project/board"
          params={{ project: link.project }}
          search={{ card: link.card }}
          className={className}
        >
          {link.label}
        </Link>
      );
    default:
      return (
        <Link to={link.to === "approvals" ? "/approvals" : "/feast"} className={className}>
          {link.label}
        </Link>
      );
  }
}

/** Show a notification as read in every loaded list, without moving it. */
function useShowRead(): (id: string) => void {
  const qc = useQueryClient();
  return (id) => {
    let listed = false;
    for (const [key, data] of qc.getQueriesData<InboxPages>({ queryKey: ["notifications"] })) {
      if (!data) continue;
      const next = markReadInPages(data, id, (key[1] ?? {}) as InboxSearch);
      listed ||= next !== data;
      qc.setQueryData(key, next);
    }
    qc.setQueryData<InboxNotification>(["notification", id], (n) => n && { ...n, read: true });
    // Refetching now would drop the item from an "unread" list while its dialog is open.
    void qc.invalidateQueries({ queryKey: ["notifications"], refetchType: listed ? "none" : "active" });
    void qc.invalidateQueries({ queryKey: ["state"] });
  };
}

function Actions({ n }: { n: InboxNotification }) {
  const cards = useCards(n.project ?? "");
  const optimistic = useOptimisticBoard();
  const view = useBoardView(optimistic.board, n.project ?? "", cards.data);
  const single = useSingleRepo(n.project ?? undefined);
  const actions = notificationActions(n, view.cards, single);
  return (
    <>
      {n.project && <BoardNotices project={n.project} />}
      {cards.error && (
        <p role="alert" className="mb-2 text-danger">
          Could not load the project's cards: {cards.error.message}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {actions.map((a) =>
          a.to === "retry" ? (
            <button
              key="retry"
              type="button"
              disabled={view.pending.has(a.card)}
              onClick={() => void retryBlocked(optimistic, a.project, a.card, (q) => window.confirm(q))}
              className={BUTTON}
            >
              Retry {a.card}
            </button>
          ) : (
            <Target key={a.to} link={a} className={BUTTON} />
          ),
        )}
      </div>
    </>
  );
}

/** One notification, whole, with what can be done about it. Opening it marks it read. */
export function NotificationModal({ id, onClose }: { id: string; onClose: () => void }) {
  const notification = useQuery({
    queryKey: ["notification", id],
    queryFn: () => api<InboxNotification>("GET", notificationPath(id)),
  });
  const showRead = useShowRead();
  const [readError, setReadError] = useState<string | null>(null);
  const n = notification.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per notification, when it first loads
  useEffect(() => {
    if (n)
      readNotification(n, { request: api, update: showRead }).catch((e: unknown) =>
        setReadError(e instanceof Error ? e.message : String(e)),
      );
  }, [n?.id]);
  return (
    <CardLinks project={n?.project ?? null}>
      <Modal
        title={n?.title ?? "Notification"}
        onClose={onClose}
        returnTo={() => document.getElementById(inboxItemId(id)) ?? document.getElementById(INBOX_HEADING)}
      >
        {notification.isPending && <p role="status">Loading…</p>}
        {notification.error && (
          <p role="alert" className="text-danger">
            Could not load this notification: {notification.error.message}
          </p>
        )}
        {readError && (
          <p role="alert" className="mb-2 text-danger">
            Could not mark it read: {readError}
          </p>
        )}
        {n && (
          <>
            <p className="whitespace-pre-wrap break-words">
              <CardText text={n.body} />
            </p>
            <p className="mt-3 text-muted">
              <time dateTime={n.at}>{new Date(n.at).toLocaleString()}</time>
              {n.project && (
                <>
                  {" · "}
                  <Link to="/p/$project" params={{ project: n.project }} className={LINK}>
                    {n.project}
                  </Link>
                </>
              )}
            </p>
            <Actions n={n} />
          </>
        )}
      </Modal>
    </CardLinks>
  );
}
