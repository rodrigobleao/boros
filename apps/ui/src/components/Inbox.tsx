import { displayCardRefs, type InboxNotification, type InboxPage } from "@boros/shared";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { useRef, useState } from "react";
import { api, enablePush } from "../lib/api";
import { filterGroups, type InboxSearch, inboxPath, toggleFilter, toolbarMove } from "../lib/inbox";
import { useSingleRepo } from "../lib/project";

export const INBOX_HEADING = "inbox-heading";
export const inboxItemId = (id: string): string => `notification-${id}`;

const BUTTON =
  "rounded-lg border border-border px-3 py-1 text-sm hover:text-hover hover:border-hover transition-colors";

function Filters({
  search,
  counts,
  onChange,
}: {
  search: InboxSearch;
  counts: InboxPage["counts"] | undefined;
  onChange: (search: InboxSearch) => void;
}) {
  const groups = filterGroups(search, counts);
  const total = groups.reduce((n, g) => n + g.options.length, 0);
  // One tab stop for the whole toolbar: the button last used.
  const [stop, setStop] = useState(0);
  const toolbar = useRef<HTMLDivElement>(null);
  let index = 0;
  return (
    <div
      ref={toolbar}
      role="toolbar"
      aria-label="Filter notifications"
      className="mb-3 flex flex-col gap-2"
      onKeyDown={(e) => {
        const next = toolbarMove(Math.min(stop, total - 1), e.key, total);
        if (next === null) return;
        e.preventDefault();
        setStop(next);
        toolbar.current?.querySelectorAll("button")[next]?.focus();
      }}
    >
      {groups.map((group) => (
        <fieldset key={group.key} className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">{group.label}</legend>
          {group.options.map((o) => {
            const at = index++;
            return (
              <button
                key={o.value ?? "all"}
                type="button"
                aria-pressed={o.pressed}
                tabIndex={at === Math.min(stop, total - 1) ? 0 : -1}
                onFocus={() => setStop(at)}
                onClick={() => onChange(toggleFilter(search, group.key, o.value))}
                className={clsx(BUTTON, o.pressed && "bg-selected font-semibold")}
              >
                {o.label}
                {o.count !== undefined && <span className="ml-1 text-muted">{o.count}</span>}
              </button>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

function Item({ n, search }: { n: InboxNotification; search: InboxSearch }) {
  const single = useSingleRepo(n.project ?? undefined);
  return (
    <li className={clsx(!n.read && "border-l-4 border-accent")}>
      <Link
        id={inboxItemId(n.id)}
        to="/inbox/$notification"
        params={{ notification: n.id }}
        search={search}
        aria-haspopup="dialog"
        className="block px-4 py-3 hover:bg-highlight hover:text-hover transition-colors"
      >
        {!n.read && <span className="sr-only">Unread: </span>}
        <span className={clsx("block break-words", !n.read && "font-semibold")}>
          {displayCardRefs(n.title, single)}
        </span>
        <span className="line-clamp-2 break-words text-sm">{displayCardRefs(n.body, single)}</span>
        <span className="block text-xs text-muted">
          {new Date(n.at).toLocaleString()}
          {n.project && ` · ${n.project}`} · {n.level.replace("_", " ")} · {n.pushed ? "pushed" : "silent"}
        </span>
      </Link>
    </li>
  );
}

/** The notification center, filtered by what its address says. */
export function Inbox({
  search,
  onSearch,
}: {
  search: InboxSearch;
  onSearch: (search: InboxSearch) => void;
}) {
  const qc = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: ["notifications", search],
    queryFn: ({ pageParam }) => api<InboxPage>("GET", inboxPath(search, pageParam)),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const run = async (action: () => Promise<string | null>) => {
    try {
      setNotice(await action());
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="mx-auto max-w-3xl p-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 id={INBOX_HEADING} tabIndex={-1} className="text-xl font-semibold">
          Inbox
        </h1>
        <button
          type="button"
          className={clsx(BUTTON, "ml-auto")}
          onClick={() =>
            void run(async () => {
              await api("POST", "/api/notifications/read");
              await qc.invalidateQueries({ queryKey: ["state"] });
              await qc.invalidateQueries({ queryKey: ["notifications"] });
              return null;
            })
          }
        >
          Mark all read
        </button>
        <button
          type="button"
          className="rounded-lg bg-accent px-3 py-1 text-sm text-on-accent hover:bg-accent-hover transition-colors"
          onClick={() =>
            void run(async () =>
              (await enablePush())
                ? "Push enabled on this device."
                : "Push is not available here. On iPhone, add boros to the Home Screen first.",
            )
          }
        >
          Enable push on this device
        </button>
      </div>
      {notice && (
        <p role="status" className="mb-3 rounded-lg bg-accent-soft px-3 py-2 text-sm">
          {notice}
        </p>
      )}
      <Filters search={search} counts={list.data?.pages[0]?.counts} onChange={onSearch} />
      {list.error && (
        <p role="alert" className="mb-3 text-danger">
          Could not load the notifications: {list.error.message}
        </p>
      )}
      {list.isPending && <p className="text-muted">Loading…</p>}
      {list.data && items.length === 0 && <p className="text-muted">No notifications here.</p>}
      <ul className="divide-y divide-border rounded-xl bg-surface">
        {items.map((n) => (
          <Item key={n.id} n={n} search={search} />
        ))}
      </ul>
      {list.hasNextPage && (
        <button
          type="button"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
          className={clsx(BUTTON, "mt-3 w-full")}
        >
          {list.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
