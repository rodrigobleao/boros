import {
  type BacklogLane,
  type Card,
  type InboxNotification,
  resolveCardRef,
  type SessionInfo,
} from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, Outlet, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { ApprovalBatch, useTrain } from "../components/ApprovalBatch";
import { ModelChip } from "../components/BiteSplit";
import { BoardBody } from "../components/BoardBody";
import { boardShowsColumns, LickAll } from "../components/BoardColumns";
import { BreakerClose } from "../components/BreakerClose";
import {
  AttemptChip,
  BoardNotices,
  CardActions,
  CardDetailsModal,
  Loader,
  useCardAttempts,
} from "../components/CardDetails";
import { CardRefLink } from "../components/CardLink";
import { ElapsedTimer, InfoTip } from "../components/CardReason";
import { Chat } from "../components/Chat";
import { DigestBody, HomeDigest } from "../components/DigestViews";
import { BoardWithIdeas, SaveIdeaButton } from "../components/IdeasColumn";
import { Inbox } from "../components/Inbox";
import { InterviewQueue } from "../components/InterviewQueue";
import { NotificationModal } from "../components/NotificationModal";
import { PendingActionItem } from "../components/PendingAction";
import { PriorityChip } from "../components/PriorityChip";
import { QueueList } from "../components/QueueList";
import { RiskChip } from "../components/RiskChip";
import { RunSummaryModal } from "../components/RunSummary";
import { SloPanel } from "../components/SloPanel";
import { SweepSection } from "../components/Sweep";
import { api, confirmWithPasskey, enablePush, registerPasskey } from "../lib/api";
import { type AttemptView, cardAttemptView } from "../lib/attempt-state";
import { approveMerge, biteCard } from "../lib/board-actions";
import { createCardTarget, starterText } from "../lib/board-empty";
import { useBoardView, useOptimisticBoard } from "../lib/board-react";
import { isEditable } from "../lib/card-edit";
import { positionTag, reasonNote } from "../lib/card-face";
import { showsLogs } from "../lib/card-history";
import { waitingView } from "../lib/card-waiting";
import { historyChats } from "../lib/chats";
import { useCards, useHeart, useSessions } from "../lib/hooks";
import { captureProject, ideaOutbox, rememberedProjects, saveIdeaAction } from "../lib/idea-outbox";
import { startLickAll } from "../lib/interview-queue";
import { notificationPath } from "../lib/notification";
import { useCardRef, useCurrentProject } from "../lib/project";
import { runOfUrl } from "../lib/run-summary";
import { showSlo } from "../lib/slo";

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
      {showSlo(null) && <SloPanel className="mx-4 mt-3" />}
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
  const search = useSearch({ from: "/shell/p/$project" });
  const navigate = useNavigate();
  // A visit that came to write is not covered by the digest, which would also take the composer's focus.
  const [writingIn] = useState(search.compose ? project : null);
  // The starter is used once: a reload or going back must not bring it again.
  const started = useCallback(
    () => void navigate({ to: "/p/$project", params: { project }, search: {}, replace: true }),
    [navigate, project],
  );
  const chat = (
    <Chat
      session={live ?? head.data}
      project={project}
      commands
      starter={starterText(search)}
      onStarted={started}
    />
  );
  return (
    <>
      <div className="flex h-full flex-col">
        {/* An open or half-open circuit breaker, with its Close action (card 1428). */}
        <div className="mx-4 mt-3 empty:hidden">
          <BreakerClose key={project} project={project} />
        </div>
        {/* boros's SLOs (card 1201) above its own chat, collapsed to their headline. */}
        {showSlo(project) && <SloPanel className="mx-4 mt-3" />}
        <div className="min-h-0 flex-1">{chat}</div>
      </div>
      {writingIn !== project && <HomeDigest key={project} project={project} />}
    </>
  );
}

export function DigestPage() {
  const { project } = useParams({ from: "/shell/p/$project/digest" });
  return (
    <>
      <DigestBody key={project} project={project} />
      {showSlo(project) && (
        <div className="mx-auto mb-6 max-w-3xl px-4">
          <SloPanel open />
        </div>
      )}
      <SweepSection key={`sweep-${project}`} project={project} />
    </>
  );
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
  const attempts = useCardAttempts(project);
  const optimistic = useOptimisticBoard();
  const view = useBoardView(optimistic.board, project, cards.data);
  const shown = useCardRef(project);
  const bite = (id: string) => void biteCard(optimistic, project, id);
  const approve = (id: string) => void approveMerge(optimistic, project, id);
  const [selected, setSelected] = useState<{
    project: string;
    id: string;
    edit: boolean;
    logs?: boolean;
  } | null>(null);
  // A link may name the card to open (a notification's).
  const { card: linked } = useSearch({ from: "/shell/p/$project/board" });
  const navigate = useNavigate();
  const wanted = selected?.project === project ? selected.id : linked;
  // Looked up on every render, so the modal follows the board's updates.
  // `wanted` may be an old link's id (HEART-12), `#12` or `repo#12`: any reference the card answers to.
  const found = wanted ? resolveCardRef(view.cards, wanted) : null;
  const open = found?.ok ? found.card : undefined;
  // Not while loading, nor while the last card's cancellation still waits for the heart. Cards kept from the last
  // visit are not loading: they show while the heart is asked (FIX-59).
  const loading = cards.data === undefined;
  const empty = !loading && view.cards.every((c) => c.status === "cancelled") && view.removing.length === 0;
  const [lickNote, setLickNote] = useState<string | null>(null);
  const [licking, setLicking] = useState(false);
  const qc = useQueryClient();
  const lickAll = (lane: BacklogLane) => {
    setLicking(true);
    setLickNote(null);
    startLickAll(project, lane, { request: (method, path, body) => api(method, path, body) })
      .then((reply) => setLickNote(reply || null))
      .catch((e) => setLickNote(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setLicking(false);
        void qc.invalidateQueries({ queryKey: ["interviews", project] });
        void qc.invalidateQueries({ queryKey: ["state"] });
      });
  };
  const close = () => {
    setSelected(null);
    if (linked) void navigate({ to: "/p/$project/board", params: { project }, search: {}, replace: true });
  };
  return (
    <div className="h-full overflow-x-auto p-4">
      {cards.error && (
        <p className="mb-3 text-danger">Could not load the board: {(cards.error as Error).message}</p>
      )}
      <BoardNotices project={project} />
      {!empty && <InterviewQueue project={project} />}
      {lickNote && <p className="mb-3 text-muted">{lickNote}</p>}
      {view.removing.map((id) => (
        <p key={id} className="mb-3 flex items-center gap-2 text-muted">
          <Loader label={`Waiting for the heart on ${shown(id)}`} />
          Cancelling {shown(id)}
        </p>
      ))}
      <BoardWithIdeas
        project={project}
        columnsShown={boardShowsColumns(loading ? undefined : view.cards, view.removing.length > 0)}
      >
        <LickAll.Provider value={{ start: lickAll, busy: licking }}>
          <BoardBody
            cards={loading ? undefined : view.cards}
            failed={cards.isError}
            waiting={view.removing.length > 0}
            onCreate={() => void navigate(createCardTarget(project))}
            renderCard={(c) => (
              <CardItem
                key={c.id}
                project={project}
                card={c}
                pending={view.pending.has(c.id)}
                attempt={cardAttemptView(attempts.data, c.id)}
                onOpen={() => setSelected({ project, id: c.id, edit: false })}
                onEdit={() => setSelected({ project, id: c.id, edit: true })}
                onLogs={() => setSelected({ project, id: c.id, edit: false, logs: true })}
                onBite={() => bite(c.id)}
                onApprove={() => approve(c.id)}
              />
            )}
          />
        </LickAll.Provider>
      </BoardWithIdeas>
      {open && (
        <CardDetailsModal
          key={`${project}/${open.id}`}
          project={project}
          card={open}
          startEditing={selected?.edit}
          logs={selected?.logs}
          onClose={close}
          onBite={() => bite(open.id)}
          onApprove={() => approve(open.id)}
        />
      )}
    </div>
  );
}

const inProgress = (card: Card): boolean => card.status === "in_progress" || card.status === "review";

export function CardItem({
  project,
  card,
  pending,
  attempt,
  onOpen,
  onEdit,
  onLogs,
  onBite,
  onApprove,
}: {
  project: string;
  card: Card;
  /** The card waits for the heart to report a change. */
  pending: boolean;
  /** What the card's agent attempt is doing now (HEART-124); null when it has none. */
  attempt: AttemptView | null;
  onOpen: () => void;
  onEdit: () => void;
  onLogs?: () => void;
  onBite: () => void;
  onApprove: () => void;
}) {
  const shown = useCardRef(project);
  return (
    <article
      aria-busy={pending}
      className="relative rounded-xl border border-border bg-surface p-3 text-sm hover:border-hover transition-colors"
    >
      {/* Covers the card's body; the action buttons sit above it, so they never open the details. */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Details of ${shown(card.id)}: ${card.title}`}
        aria-haspopup="dialog"
        className="absolute inset-0 cursor-pointer rounded-xl"
      />
      <div className="relative flex items-start gap-2">
        {positionTag(card) && (
          <span title="Its place in the start queue" className="font-semibold text-accent">
            {positionTag(card)}
          </span>
        )}
        <p className="min-w-0 flex-1 text-muted">
          {/* Above the covering button: the reference opens the card's issue. */}
          <CardRefLink reference={shown(card.id)} url={card.issue?.url} /> · {card.type}
        </p>
        {/* Above the covering button, so the tooltips show; a tap on the chips still opens the details. */}
        {card.issue?.url && (
          <a
            href={card.issue.url}
            target="_blank"
            rel="noreferrer"
            className="relative rounded-lg border border-border px-2 text-xs hover:text-hover hover:border-hover transition-colors"
          >
            GitHub
          </a>
        )}
        <button
          type="button"
          tabIndex={-1}
          onClick={onOpen}
          className="relative flex cursor-pointer flex-col items-start gap-1"
        >
          <RiskChip risk={card.risk} />
          <PriorityChip card={card} />
          <ModelChip card={card} />
        </button>
        {isEditable(card) && !pending && (
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${shown(card.id)}: ${card.title}`}
            aria-haspopup="dialog"
            className="relative cursor-pointer rounded-lg p-1 text-muted hover:text-hover transition-colors"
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
        {pending && <Loader label={`Waiting for the heart on ${shown(card.id)}`} />}
      </div>
      <p className="mt-1 font-semibold">
        {card.title}{" "}
        {reasonNote(card) && (
          <InfoTip text={reasonNote(card) ?? ""} label={`Why ${shown(card.id)} stopped`} />
        )}
      </p>
      {(attempt || (card.attemptStartedAt && inProgress(card))) && (
        <p className="mt-1 flex items-center gap-2">
          {attempt && <AttemptChip view={attempt} />}
          {card.attemptStartedAt && inProgress(card) && <ElapsedTimer startedAt={card.attemptStartedAt} />}
        </p>
      )}
      {waitingView(card, Date.now()) && (
        <p className="mt-1 text-muted">{waitingView(card, Date.now())?.text}</p>
      )}
      {card.dependsOn.length > 0 && <p className="mt-1 text-muted">After {card.dependsOn.join(", ")}</p>}
      {/* Queued by the heart (FIX-205): why it waits; it starts by itself. */}
      {card.status === "ready" && card.startQueue && (
        <p className="mt-1 text-muted">{card.startQueue.reason}</p>
      )}
      {card.status === "backlog" && card.description && (
        <p className="mt-1 line-clamp-3 text-muted">{card.description}</p>
      )}
      {/* The GitHub button is in the card's top row. */}
      <CardActions
        project={project}
        card={{ ...card, issue: undefined }}
        onBite={onBite}
        onApprove={onApprove}
        onLogs={showsLogs(card) ? onLogs : undefined}
      />
    </article>
  );
}

/**
 * The "New idea" shortcut: capture for the last project opened, which can be changed before saving. It needs neither
 * the router nor the heart: the projects come from the last time the heart answered, so it works offline.
 */
export function IdeaCapturePage() {
  const heart = useHeart();
  const kept = rememberedProjects(window.localStorage);
  const live = heart.data?.projects.map((p) => p.slug);
  const slugs = live ?? kept.slugs;
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const project = captureProject({ chosen, remembered: kept.last, slugs });
  const names = new Map(heart.data?.projects.map((p) => [p.slug, p.name]));
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 p-4">
      <h1 className="text-xl font-semibold">New idea</h1>
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">Project</span>
        <select
          value={project ?? ""}
          onChange={(e) => setChosen(e.target.value)}
          className="rounded-lg border border-border bg-input px-2 py-1"
        >
          {slugs.map((slug) => (
            <option key={slug} value={slug}>
              {names.get(slug) ?? slug}
            </option>
          ))}
        </select>
      </label>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setNote("");
        }}
        rows={5}
        aria-label="Idea"
        // biome-ignore lint/a11y/noAutofocus: the shortcut opens to write
        autoFocus
        className="rounded-xl border border-border bg-input px-3 py-2.5"
      />
      <div className="flex items-center gap-3">
        <SaveIdeaButton
          text={project ? text : ""}
          onSave={() =>
            saveIdeaAction({
              outbox: ideaOutbox(),
              project,
              text,
              onSaved: (n) => {
                setText("");
                setNote(n);
              },
              onFailed: setNote,
            })
          }
        />
        <p role="status" className="text-sm text-muted">
          {note}
        </p>
      </div>
    </div>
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

/** The Inbox; a notification opened over it is the nested route, so the list stays as it was. */
export function InboxPage() {
  const search = useSearch({ from: "/shell/inbox" });
  const navigate = useNavigate();
  return (
    <>
      <Inbox search={search} onSearch={(next) => void navigate({ to: "/inbox", search: next })} />
      <Outlet />
    </>
  );
}

/** An old card link, `/cards/<project>/<card>` (any reference): the board with that card open. */
export function CardRedirect() {
  const { project, card } = useParams({ from: "/shell/cards/$project/$card" });
  return <Navigate to="/p/$project/board" params={{ project }} search={{ card }} replace />;
}

/** A run's summary at its own address (a link to it); closing it goes to the project's chat. */
export function RunSummaryPage() {
  const { project, run } = useParams({ from: "/shell/p/$project/runs/$run" });
  const navigate = useNavigate();
  const id = Number(run);
  if (!Number.isInteger(id) || id <= 0) return <p className="p-6 text-danger">No such run summary.</p>;
  return (
    <RunSummaryModal
      key={`${project}/${id}`}
      project={project}
      id={id}
      onClose={() => void navigate({ to: "/p/$project", params: { project }, replace: true })}
    />
  );
}

/** A notification that ends a run opens the run's summary (from a push or the Inbox); any other, its own modal. */
export function NotificationRoute() {
  const { notification } = useParams({ from: "/shell/inbox/$notification" });
  const search = useSearch({ from: "/shell/inbox" });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const n = useQuery({
    queryKey: ["notification", notification],
    queryFn: () => api<InboxNotification>("GET", notificationPath(notification)),
  });
  const run = runOfUrl(n.data?.url);
  const isRun = run !== null;
  const unread = n.data?.read === false;
  // Opening it reads it, as NotificationModal does for the others.
  useEffect(() => {
    if (!isRun || !unread) return;
    api("POST", `${notificationPath(notification)}/read`)
      .then(() => qc.invalidateQueries({ queryKey: ["notifications"] }))
      .catch((e: unknown) =>
        console.warn(
          `Could not mark notification ${notification} read: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }, [isRun, unread, notification, qc]);
  if (n.isPending) return null;
  if (run)
    return (
      <RunSummaryModal
        key={`${run.project}/${run.id}`}
        project={run.project}
        id={run.id}
        onClose={() => void navigate({ to: "/inbox", search, replace: true })}
      />
    );
  return (
    <NotificationModal
      key={notification}
      id={notification}
      onClose={() => void navigate({ to: "/inbox", search, replace: true })}
    />
  );
}

/** A merge waiting for the user. The heart names only the card, so its risk comes from the project's cards. */
export function ApprovalsPage() {
  const heart = useHeart();
  const train = useTrain();
  const waiting = train.data?.waiting ?? [];
  const actions = heart.data?.pendingActions ?? [];
  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Approvals</h1>
      <p className="mb-4 text-sm text-muted">
        Merges and writes ask for Face ID or Touch ID. A head's card actions need only a tap, here or in its
        chat.
      </p>
      {train.error && <p className="mb-3 text-danger">{String(train.error)}</p>}
      <section aria-labelledby="waiting-for-you" className="mb-6">
        <h2 id="waiting-for-you" className="mb-2 text-lg font-semibold">
          Waiting for you
        </h2>
        <ApprovalBatch waiting={waiting} />
        {actions.length > 0 && (
          <ul className="mt-3 flex flex-col gap-2">
            {actions.map((a) => (
              <li key={a.id}>
                <PendingActionItem action={a} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="merge-queue">
        <h2 id="merge-queue" className="mb-2 text-lg font-semibold">
          Merge queue
        </h2>
        <QueueList queue={train.data?.queue ?? []} removed={train.data?.removed ?? []} />
      </section>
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
