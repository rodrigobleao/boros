import { displayCardRefs, type SessionInfo } from "@boros/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { useState } from "react";
import { api } from "../lib/api";
import { sidebarChats } from "../lib/chats";
import { useUnread } from "../lib/hooks";
import { useSingleRepo } from "../lib/project";

const ITEM =
  "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-highlight hover:text-hover [&.active]:bg-selected [&.active]:font-semibold";
const SMALL =
  "shrink-0 rounded-lg px-2 py-1 text-sm text-muted hover:bg-highlight hover:text-hover transition-colors";

/**
 * A project's head chats in the sidebar (ADR 0027): Boros Head pinned first, then the open chats with an unread
 * marker. "+" opens a new chat; the Boros Head's menu starts a fresh Boros Head.
 */
export function ChatList({ project, sessions }: { project: string; sessions: SessionInfo[] }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const unread = useUnread();
  const single = useSingleRepo(project);
  const shown = (title: string) => displayCardRefs(title, single);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { boros, open } = sidebarChats(sessions);

  async function run(fn: () => Promise<SessionInfo | null | undefined>, then?: (s: SessionInfo) => void) {
    setError(null);
    try {
      const s = await fn();
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      await qc.invalidateQueries({ queryKey: ["head"] });
      if (s && then) then(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const openChat = (s: SessionInfo) =>
    void navigate({ to: "/p/$project/chat/$session", params: { project, session: s.id } });

  return (
    <section aria-label="Chats">
      <div className="flex items-center">
        <Link to="/p/$project" params={{ project }} activeOptions={{ exact: true }} className={ITEM}>
          Boros Head
          {boros && unread.has(boros.id) && <UnreadDot />}
        </Link>
        <div className="relative">
          <button
            type="button"
            className={SMALL}
            aria-label="Boros Head menu"
            aria-expanded={menu}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(!menu);
            }}
          >
            ⋯
          </button>
          {menu && (
            <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-border bg-surface p-1 text-sm shadow-lg">
              <button
                type="button"
                className="w-full rounded-lg px-3 py-2 text-left hover:bg-highlight hover:text-hover transition-colors"
                onClick={() => {
                  setMenu(false);
                  if (!window.confirm("Start a new Boros Head? The current one moves to History.")) return;
                  void run(
                    () => api<SessionInfo>("POST", `/api/projects/${project}/chats/boros`),
                    () => void navigate({ to: "/p/$project", params: { project } }),
                  );
                }}
              >
                New Boros Head chat
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className={SMALL}
          aria-label="New chat"
          title="New chat"
          onClick={(e) => {
            e.stopPropagation();
            void run(() => api<SessionInfo>("POST", `/api/projects/${project}/chats`, {}), openChat);
          }}
        >
          +
        </button>
      </div>
      {open.map((s) => (
        <div key={s.id} className="group flex items-center">
          <Link
            to="/p/$project/chat/$session"
            params={{ project, session: s.id }}
            className={clsx(ITEM, "text-sm")}
            title={shown(s.title)}
          >
            <span className="truncate">{shown(s.title)}</span>
            {unread.has(s.id) && <UnreadDot />}
          </Link>
          <button
            type="button"
            className={SMALL}
            aria-label={`Rename ${s.title}`}
            title="Rename"
            onClick={(e) => {
              e.stopPropagation();
              const title = window.prompt("Chat name", s.title)?.trim();
              if (title && title !== s.title)
                void run(() => api<SessionInfo>("POST", `/api/chats/${s.id}/rename`, { title }));
            }}
          >
            ✎
          </button>
          <button
            type="button"
            className={SMALL}
            aria-label={`Archive ${shown(s.title)}`}
            title="Archive: it moves to History"
            onClick={(e) => {
              e.stopPropagation();
              void run(
                () => api<SessionInfo>("POST", `/api/chats/${s.id}/archive`),
                () => void navigate({ to: "/p/$project", params: { project } }),
              );
            }}
          >
            ×
          </button>
        </div>
      ))}
      {error && (
        <p role="alert" className="px-3 pt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function UnreadDot() {
  return <span role="img" aria-label="Unread" className="size-2 shrink-0 rounded-full bg-accent" />;
}
