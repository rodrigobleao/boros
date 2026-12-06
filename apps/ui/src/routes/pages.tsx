import type { Card, SessionInfo } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { BoardNotices, CardActions, CardDetailsModal, Loader } from "../components/CardDetails";
import { Chat } from "../components/Chat";
import { DecisionList } from "../components/DecisionList";
import { DigestPanel } from "../components/DigestPanel";
import { InterviewQueue } from "../components/InterviewQueue";
import { PendingActionItem } from "../components/PendingAction";
import { api, confirmWithPasskey, enablePush, registerPasskey } from "../lib/api";
import { boardColumns } from "../lib/backlog";
import { approveMerge, biteCard } from "../lib/board-actions";
import { useBoardView, useOptimisticBoard } from "../lib/board-react";
import { isEditable } from "../lib/card-edit";
import { historyChats } from "../lib/chats";
import { useCards, useHeart, useSessions } from "../lib/hooks";
import { useCurrentProject } from "../lib/project";
import { STATUS_DOT, STATUS_TEXT } from "../lib/status";

function useHead(project: string | null) {
  return useQuery({
    queryKey: ["head", project ?? ""],
    queryFn: () => api<SessionInfo>("POST", "/api/head", { project }),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Keep the head session fresh from live updates (state, cost). */
function useLiveSession(id: string | undefined, project: string | null): SessionInfo | undefined {
  const sessions = useSessions(project);
  return sessions.data?.find((s) => s.id === id);
}

interface SetupItem {
  id: string;
  label: string;
  done: boolean;
  fix: string;
}

/** First-run checklist (decision G7). Disappears once everything is done. */
function SetupChecklist() {
  const q = useQuery({
    queryKey: ["setup"],
    queryFn: () => api<SetupItem[]>("GET", "/api/setup"),
    refetchInterval: 60_000,
  });
  const [push, setPush] = useState(
    typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const items: SetupItem[] = [
    ...(q.data ?? []),
    { id: "push", label: "Push notifications on this device", done: push, fix: "" },
  ];
  if (!q.data || items.every((i) => i.done)) return null;
  return (
    <details open className="mx-4 mt-3 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <summary className="cursor-pointer font-semibold hover:text-hover transition-colors">
        Finish setting up boros ({items.filter((i) => i.done).length} of {items.length})
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className={i.done ? "text-success" : "text-warning"}>{i.done ? "Done" : "To do"}</span>
            <span className="font-semibold">{i.label}</span>
            {!i.done &&
              (i.id === "push" ? (
                <button
                  type="button"
                  className="underline hover:text-hover transition-colors"
                  onClick={async () => setPush(await enablePush())}
                >
                  Enable push
                </button>
              ) : (
                <span className="text-muted">{i.fix}</span>
              ))}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The project's own chat when there is a project (the last one used); otherwise starting one. */
export function HomePage() {
  const project = useCurrentProject();
  const heart = useHeart();
  const navigate = useNavigate();
  useEffect(() => {
    if (project) void navigate({ to: "/p/$project", params: { project }, replace: true });
  }, [project, navigate]);
  if (heart.isLoading || project) return <p className="p-6 text-muted">Loading…</p>;
  return <NewProjectPage />;
}

/** The general chat, outside any project: where projects are started (hatch) or adopted (coil). */
export function NewProjectPage() {
  const head = useHead(null);
  const live = useLiveSession(head.data?.id, null);
  return (
    <div className="flex h-full flex-col">
      <SetupChecklist />
      <div className="min-h-0 flex-1">
        <Chat session={live ?? head.data} project={null} commands />
      </div>
    </div>
  );
}

export function ProjectChatPage() {
  const { project } = useParams({ from: "/shell/p/$project" });
  const head = useHead(project);
  const live = useLiveSession(head.data?.id, project);
  return <Chat session={live ?? head.data} project={project} commands />;
}

export function FangPage() {
  const { project, session } = useParams({ from: "/shell/p/$project/fang/$session" });
  const sessions = useSessions(project);
  // Accepts a session id or a card id (notification links use the card id).
  const s =
    sessions.data?.find((x) => x.id === session) ??
    sessions.data
      ?.filter((x) => x.cardId === session && x.kind === "fang")
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (sessions.isLoading) return <p className="p-6 text-muted">Loading…</p>;
  if (!s) return <p className="p-6 text-muted">This agent is not in this project.</p>;
  return <Chat session={s} project={project} commands={false} />;
}

/** One of the project's head chats, open or archived (History). */
export function HeadChatPage() {
  const { project, session } = useParams({ from: "/shell/p/$project/chat/$session" });
  const sessions = useSessions(project);
  const s = sessions.data?.find((x) => x.id === session);
  if (sessions.isLoading) return <p className="p-6 text-muted">Loading…</p>;
  if (!s) return <p className="p-6 text-muted">This chat is not in this project.</p>;
  return <Chat session={s} project={project} commands />;
}

export function TrailPage() {
  const { project } = useParams({ from: "/shell/p/$project/trail" });
  const sessions = useSessions(project);
  const ended = (sessions.data ?? []).filter((s) => s.state === "ended" && s.kind !== "head");
  const history = historyChats(sessions.data ?? []);
  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Trail</h1>
      <p className="mb-4 text-sm text-muted">
        Agents whose card ended. Full transcripts are kept for the retention set in Settings; card reports
        stay on the GitHub issues.
      </p>
      {ended.length === 0 && history.length === 0 && <p className="text-muted">Nothing here yet.</p>}
      {history.length > 0 && (
        <>
          <h2 className="mb-2 font-semibold">History</h2>
          <ul className="mb-4 divide-y divide-border rounded-xl bg-surface">
            {history.map((s) => (
              <li key={s.id}>
                <Link
                  to="/p/$project/chat/$session"
                  params={{ project, session: s.id }}
                  className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-highlight hover:text-hover transition-colors"
                >
                  <span className="truncate">{s.title}</span>
                  <span className="shrink-0 text-sm text-muted">
                    chat · {new Date(s.chat?.archivedAt ?? s.startedAt).toLocaleDateString()}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <ul className="divide-y divide-border rounded-xl bg-surface">
        {ended.map((s) => (
          <li key={s.id}>
            <Link
              to="/p/$project/fang/$session"
              params={{ project, session: s.id }}
              className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-highlight hover:text-hover transition-colors"
            >
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 text-sm text-muted">
                {s.kind === "chew" ? "review" : s.runtime} · ${s.costUsd.toFixed(2)} ·{" "}
                {new Date(s.endedAt ?? s.startedAt).toLocaleDateString()}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BoardPage() {
  const { project } = useParams({ from: "/shell/p/$project/board" });
  const cards = useCards(project);
  const optimistic = useOptimisticBoard();
  const view = useBoardView(optimistic.board, project, cards.data);
  const bite = (id: string) => void biteCard(optimistic, project, id);
  const approve = (id: string) => void approveMerge(optimistic, project, id);
  const columns = boardColumns(view.cards);
  const [selected, setSelected] = useState<{ project: string; id: string; edit: boolean } | null>(null);
  // Looked up on every render, so the modal follows the board's updates.
  const open = selected?.project === project ? view.cards.find((c) => c.id === selected.id) : undefined;
  return (
    <div className="h-full overflow-x-auto p-4">
      {cards.error && (
        <p className="mb-3 text-danger">Could not load the board: {(cards.error as Error).message}</p>
      )}
      <BoardNotices project={project} />
      <InterviewQueue project={project} hasBacklog={view.cards.some((c) => c.status === "backlog")} />
      {view.removing.map((id) => (
        <p key={id} className="mb-3 flex items-center gap-2 text-muted">
          <Loader label={`Waiting for the heart on ${id}`} />
          Cancelling {id}
        </p>
      ))}
      {cards.data?.length === 0 && (
        <p className="mb-3 text-muted">
          No cards yet. Tell boros what you want in the chat; it plans the cards after the interview.
        </p>
      )}
      <div className="flex gap-3">
        {columns.map((column) => (
          <section key={column.key} className="w-72 shrink-0">
            <h2
              className={clsx("mb-2 flex items-center gap-2 px-1 font-semibold", STATUS_TEXT[column.status])}
            >
              <span className={clsx("size-2 rounded-full", STATUS_DOT[column.status])} aria-hidden="true" />
              {column.label} <span className="font-normal text-muted">{column.cards.length}</span>
            </h2>
            <div className="flex flex-col gap-2">
              {column.cards.map((c) => (
                <CardItem
                  key={c.id}
                  project={project}
                  card={c}
                  pending={view.pending.has(c.id)}
                  onOpen={() => setSelected({ project, id: c.id, edit: false })}
                  onEdit={() => setSelected({ project, id: c.id, edit: true })}
                  onBite={() => bite(c.id)}
                  onApprove={() => approve(c.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
      <DigestPanel project={project} />
      <DecisionList project={project} />
      {open && (
        <CardDetailsModal
          key={`${project}/${open.id}`}
          project={project}
          card={open}
          startEditing={selected?.edit}
          onClose={() => setSelected(null)}
          onBite={() => bite(open.id)}
          onApprove={() => approve(open.id)}
        />
      )}
    </div>
  );
}

function CardItem({
  project,
  card,
  pending,
  onOpen,
  onEdit,
  onBite,
  onApprove,
}: {
  project: string;
  card: Card;
  /** The card waits for the heart to report a change. */
  pending: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onBite: () => void;
  onApprove: () => void;
}) {
  return (
    <article
      aria-busy={pending}
      className="relative rounded-xl border border-border bg-surface p-3 text-sm hover:border-hover transition-colors"
    >
      {/* Covers the card's body; the action buttons sit above it, so they never open the details. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Details of ${card.id}: ${card.title}`}
        aria-haspopup="dialog"
        className="absolute inset-0 cursor-pointer rounded-xl"
      />
      {isEditable(card) && !pending && (
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${card.id}: ${card.title}`}
          aria-haspopup="dialog"
          className="absolute top-2 right-2 cursor-pointer rounded-lg p-1 text-muted hover:text-hover transition-colors"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
        </button>
      )}
      {pending && (
        <span className="absolute top-3 right-3">
          <Loader label={`Waiting for the heart on ${card.id}`} />
        </span>
      )}
      <p className={clsx("text-muted", (isEditable(card) || pending) && "pr-7")}>
        {card.id} · {card.type} · {card.repo}
        {card.risk === "high" && <span className="ml-1 text-warning">· high risk</span>}
      </p>
      <p className="mt-1 font-semibold">{card.title}</p>
      {card.dependsOn.length > 0 && <p className="mt-1 text-muted">After {card.dependsOn.join(", ")}</p>}
      {card.status === "backlog" && card.description && (
        <p className="mt-1 line-clamp-3 text-muted">{card.description}</p>
      )}
      <CardActions project={project} card={card} onBite={onBite} onApprove={onApprove} />
    </article>
  );
}

export function ProjectsPage() {
  const heart = useHeart();
  return (
    <div className="mx-auto max-w-3xl p-4">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Projects</h1>
        <Link to="/new" className="rounded-lg px-3 py-1 text-sm text-link transition-colors hover:text-hover">
          New project
        </Link>
      </div>
      <ul className="divide-y divide-border rounded-xl bg-surface">
        {heart.data?.projects.map((p) => (
          <li key={p.slug}>
            <Link
              to="/p/$project"
              params={{ project: p.slug }}
              className="block px-4 py-3 hover:bg-highlight hover:text-hover transition-colors"
            >
              <p className="font-semibold">{p.name}</p>
              <p className="text-sm text-muted">{p.repos.map((r) => r.github).join(", ")}</p>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        New project or existing repository? Ask boros on the home chat (hatch / coil).
      </p>
    </div>
  );
}

interface NotificationRow {
  id: string;
  event: string;
  level: string;
  title: string;
  body: string;
  url: string | null;
  pushed: number;
  read: number;
  at: string;
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api<NotificationRow[]>("GET", "/api/notifications"),
  });
  const [push, setPush] = useState<string | null>(null);
  return (
    <div className="mx-auto max-w-3xl p-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">Inbox</h1>
        <button
          type="button"
          className="ml-auto rounded-lg border border-border px-3 py-1 text-sm hover:text-hover hover:border-hover transition-colors"
          onClick={async () => {
            await api("POST", "/api/notifications/read");
            await qc.invalidateQueries({ queryKey: ["state"] });
            await qc.invalidateQueries({ queryKey: ["notifications"] });
          }}
        >
          Mark all read
        </button>
        <button
          type="button"
          className="rounded-lg bg-accent px-3 py-1 text-sm text-on-accent hover:bg-accent-hover transition-colors"
          onClick={async () =>
            setPush(
              (await enablePush())
                ? "Push enabled on this device."
                : "Push is not available here. On iPhone, add boros to the Home Screen first.",
            )
          }
        >
          Enable push on this device
        </button>
      </div>
      {push && <p className="mb-3 rounded-lg bg-accent-soft px-3 py-2 text-sm">{push}</p>}
      <ul className="divide-y divide-border rounded-xl bg-surface">
        {(list.data ?? []).map((n) => (
          <li key={n.id} className={clsx("px-4 py-3", !n.read && "border-l-4 border-accent")}>
            {n.url ? (
              <Link to={n.url} className="font-semibold hover:underline hover:text-hover transition-colors">
                {n.title}
              </Link>
            ) : (
              <p className="font-semibold">{n.title}</p>
            )}
            <p className="text-sm">{n.body}</p>
            <p className="text-xs text-muted">
              {new Date(n.at).toLocaleString()} · {n.level.replace("_", " ")} ·{" "}
              {n.pushed ? "pushed" : "silent"}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ApprovalsPage() {
  const heart = useHeart();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["state"] });
  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Approvals</h1>
      <p className="mb-4 text-sm text-muted">
        Merges and writes ask for Face ID or Touch ID. A head's card actions need only a tap, here or in its
        chat.
      </p>
      {error && <p className="mb-3 text-danger">{error}</p>}
      <ul className="flex flex-col gap-2">
        {heart.data?.approvals.map((key) => {
          const [project, card] = key.split("/");
          return (
            <li key={key} className="flex items-center justify-between rounded-xl bg-surface px-4 py-3">
              <span>
                Merge high-risk card {card} in {project}
              </span>
              <button
                type="button"
                className="rounded-lg bg-warning px-3 py-1 text-on-warning hover:bg-accent-hover transition-colors"
                onClick={async () => {
                  try {
                    await api("POST", `/api/cards/${project}/${card}/approve`);
                    await refresh();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Approve merge
              </button>
            </li>
          );
        })}
        {heart.data?.pendingActions.map((a) => (
          <li key={a.id}>
            <PendingActionItem action={a} />
          </li>
        ))}
        {(heart.data?.approvals.length ?? 0) + (heart.data?.pendingActions.length ?? 0) === 0 && (
          <p className="text-muted">Nothing waiting for you.</p>
        )}
      </ul>
    </div>
  );
}

export function LoginPage({ hasDevices, onDone }: { hasDevices: boolean; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm text-center">
        <img src="/logo.svg" alt="boros" className="mx-auto mb-6 h-24 w-24" />
        {hasDevices ? (
          <>
            <p className="mb-4">Unlock boros with this device's passkey.</p>
            <button
              type="button"
              className="w-full rounded-xl bg-accent py-3 font-semibold text-on-accent hover:bg-accent-hover transition-colors"
              onClick={async () => {
                try {
                  await confirmWithPasskey();
                  onDone();
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              Unlock
            </button>
            <details className="mt-6 text-left text-sm">
              <summary className="cursor-pointer text-muted hover:text-hover transition-colors">
                Add this device
              </summary>
              <PairForm code={code} setCode={setCode} onDone={onDone} setError={setError} />
            </details>
          </>
        ) : (
          <>
            <p className="mb-4">
              Pair this device. Run <code>boros pair</code> on the Mac and type the code.
            </p>
            <PairForm code={code} setCode={setCode} onDone={onDone} setError={setError} />
          </>
        )}
        {error && <p className="mt-4 text-danger">{error}</p>}
      </div>
    </div>
  );
}

function PairForm({
  code,
  setCode,
  onDone,
  setError,
}: {
  code: string;
  setCode: (s: string) => void;
  onDone: () => void;
  setError: (s: string) => void;
}) {
  return (
    <form
      className="mt-2 flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await registerPasskey(code);
          onDone();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      <input
        value={code}
        onChange={(e) => setCode(e.target.value)}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="Pairing code"
        aria-label="Pairing code"
        className="flex-1 rounded-xl border border-border bg-input px-3 py-2"
      />
      <button
        type="submit"
        className="rounded-xl bg-accent px-4 font-semibold text-on-accent hover:bg-accent-hover transition-colors"
      >
        Pair
      </button>
    </form>
  );
}
