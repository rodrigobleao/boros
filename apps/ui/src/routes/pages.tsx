import { CARD_STATUSES, type Card, type CardStatus, type SessionInfo } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import clsx from "clsx";
import { useState } from "react";
import { Chat } from "../components/Chat";
import { api, confirmWithPasskey, enablePush, registerPasskey } from "../lib/api";
import { useCards, useHeart, useSessions } from "../lib/hooks";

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
    <details open className="mx-4 mt-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
      <summary className="cursor-pointer font-semibold">
        Finish setting up BOROS ({items.filter((i) => i.done).length} of {items.length})
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className={i.done ? "text-teal" : "text-amber"}>{i.done ? "Done" : "To do"}</span>
            <span className="font-semibold">{i.label}</span>
            {!i.done &&
              (i.id === "push" ? (
                <button type="button" className="underline" onClick={async () => setPush(await enablePush())}>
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

export function HomePage() {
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

export function TrailPage() {
  const { project } = useParams({ from: "/shell/p/$project/trail" });
  const sessions = useSessions(project);
  const ended = (sessions.data ?? []).filter((s) => s.state === "ended" && s.kind !== "head");
  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Trail</h1>
      <p className="mb-4 text-sm text-muted">
        Agents whose card ended. Full transcripts are kept for the retention set in Settings; card reports
        stay on the GitHub issues.
      </p>
      {ended.length === 0 && <p className="text-muted">Nothing here yet.</p>}
      <ul className="divide-y divide-line rounded-xl bg-surface">
        {ended.map((s) => (
          <li key={s.id}>
            <Link
              to="/p/$project/fang/$session"
              params={{ project, session: s.id }}
              className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-teal-soft"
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

const COLUMN_LABEL: Record<CardStatus, string> = {
  ready: "Ready",
  in_progress: "In progress",
  review: "In review",
  needs_decision: "Needs you",
  awaiting_approval: "Awaiting approval",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

export function BoardPage() {
  const { project } = useParams({ from: "/shell/p/$project/board" });
  const cards = useCards(project);
  const qc = useQueryClient();
  const bite = useMutation({
    mutationFn: (id: string) =>
      api<{ reply: string }>("POST", "/api/command", { project, command: "bite", arg: id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cards", project] }),
  });
  const approve = useMutation({
    mutationFn: (id: string) => api("POST", `/api/cards/${project}/${id}/approve`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cards", project] }),
  });
  const columns = CARD_STATUSES.filter((s) => s !== "cancelled");
  const by = (s: CardStatus) => (cards.data ?? []).filter((c) => c.status === s);
  return (
    <div className="h-full overflow-x-auto p-4">
      {cards.error && (
        <p className="mb-3 text-danger">Could not load the board: {(cards.error as Error).message}</p>
      )}
      {cards.data?.length === 0 && (
        <p className="mb-3 text-muted">
          No cards yet. Tell BOROS what you want in the chat; it plans the cards after the interview.
        </p>
      )}
      <div className="flex gap-3">
        {columns.map((status) => (
          <section key={status} className="w-72 shrink-0">
            <h2
              className={clsx(
                "mb-2 px-1 font-semibold",
                (status === "needs_decision" || status === "awaiting_approval") && "text-amber",
              )}
            >
              {COLUMN_LABEL[status]} <span className="font-normal text-muted">{by(status).length}</span>
            </h2>
            <div className="flex flex-col gap-2">
              {by(status).map((c) => (
                <CardItem
                  key={c.id}
                  card={c}
                  onBite={() => bite.mutate(c.id)}
                  onApprove={() => approve.mutate(c.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function CardItem({ card, onBite, onApprove }: { card: Card; onBite: () => void; onApprove: () => void }) {
  return (
    <article className="rounded-xl border border-line bg-surface p-3 text-sm">
      <p className="text-muted">
        {card.id} · {card.type} · {card.repo}
        {card.risk === "high" && <span className="ml-1 text-amber">· high risk</span>}
      </p>
      <p className="mt-1 font-semibold">{card.title}</p>
      {card.dependsOn.length > 0 && <p className="mt-1 text-muted">After {card.dependsOn.join(", ")}</p>}
      <div className="mt-2 flex gap-2">
        {card.status === "ready" && (
          <button type="button" onClick={onBite} className="rounded-lg bg-teal px-3 py-1 text-surface">
            Bite this
          </button>
        )}
        {card.status === "awaiting_approval" && (
          <button type="button" onClick={onApprove} className="rounded-lg bg-amber px-3 py-1 text-surface">
            Approve merge
          </button>
        )}
        {card.issue && (
          <a
            href={card.issue.url}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-line px-3 py-1"
          >
            GitHub
          </a>
        )}
      </div>
    </article>
  );
}

export function ProjectsPage() {
  const heart = useHeart();
  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-4 text-xl font-semibold">All projects</h1>
      <ul className="divide-y divide-line rounded-xl bg-surface">
        {heart.data?.projects.map((p) => (
          <li key={p.slug}>
            <Link
              to="/p/$project"
              params={{ project: p.slug }}
              className="block px-4 py-3 hover:bg-teal-soft"
            >
              <p className="font-semibold">{p.name}</p>
              <p className="text-sm text-muted">{p.repos.map((r) => r.github).join(", ")}</p>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        New project or existing repository? Ask BOROS on the home chat (hatch / coil).
      </p>
    </div>
  );
}

interface NotificationRow {
  id: string;
  event: string;
  priority: string;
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
          className="ml-auto rounded-lg border border-line px-3 py-1 text-sm"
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
          className="rounded-lg bg-teal px-3 py-1 text-sm text-surface"
          onClick={async () =>
            setPush(
              (await enablePush())
                ? "Push enabled on this device."
                : "Push is not available here. On iPhone, add BOROS to the Home Screen first.",
            )
          }
        >
          Enable push on this device
        </button>
      </div>
      {push && <p className="mb-3 rounded-lg bg-teal-soft px-3 py-2 text-sm">{push}</p>}
      <ul className="divide-y divide-line rounded-xl bg-surface">
        {(list.data ?? []).map((n) => (
          <li key={n.id} className={clsx("px-4 py-3", !n.read && "border-l-4 border-teal")}>
            {n.url ? (
              <Link to={n.url} className="font-semibold hover:underline">
                {n.title}
              </Link>
            ) : (
              <p className="font-semibold">{n.title}</p>
            )}
            <p className="text-sm">{n.body}</p>
            <p className="text-xs text-muted">
              {new Date(n.at).toLocaleString()} · {n.priority} · {n.pushed ? "pushed" : "silent"}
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
                className="rounded-lg bg-amber px-3 py-1 text-surface"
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
          <li key={a.id} className="flex items-center justify-between rounded-xl bg-surface px-4 py-3">
            <span className="whitespace-pre-wrap">
              {a.summary} {a.project ? `in ${a.project}` : ""}
            </span>
            <span className="flex shrink-0 gap-2">
              <button
                type="button"
                className="rounded-lg bg-amber px-3 py-1 text-surface"
                onClick={async () => {
                  try {
                    await api("POST", `/api/actions/${a.id}/approve`);
                    await refresh();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                {a.confirm === "tap" ? "Confirm" : "Approve"}
              </button>
              <button
                type="button"
                className="rounded-lg border border-line px-3 py-1"
                onClick={async () => {
                  try {
                    await api("POST", `/api/actions/${a.id}/reject`);
                    await refresh();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Reject
              </button>
            </span>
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
        <img src="/logo.svg" alt="BOROS" className="mx-auto mb-6 h-24 w-24" />
        {hasDevices ? (
          <>
            <p className="mb-4">Unlock BOROS with this device's passkey.</p>
            <button
              type="button"
              className="w-full rounded-xl bg-teal py-3 font-semibold text-surface"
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
              <summary className="cursor-pointer text-muted">Add this device</summary>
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
        className="flex-1 rounded-xl border border-line bg-surface px-3 py-2"
      />
      <button type="submit" className="rounded-xl bg-teal px-4 font-semibold text-surface">
        Pair
      </button>
    </form>
  );
}
