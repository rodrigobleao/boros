import { type CardStatus, type ConnectivityState, displayCardRefs, type SessionInfo } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useRouter } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { pendingTotal } from "../lib/chats";
import {
  CONNECTIVITY_KEY,
  CONNECTIVITY_PATH,
  connectivityFrom,
  connectivityRefetchMs,
  offlineBanner,
} from "../lib/connectivity";
import {
  hoursLabel,
  timeUntil,
  unread,
  useCards,
  useFeast,
  useHeart,
  useLive,
  useSessions,
} from "../lib/hooks";
import { keepsScroll } from "../lib/inbox";
import { useCurrentProject, useSingleRepo } from "../lib/project";
import { agentState } from "../lib/status";
import {
  requestUpdateNow,
  shownAnswer,
  type UpdateNowAnswer,
  updateLine,
  updateNowButton,
} from "../lib/update";
import { usageShort, usageText } from "../lib/usage";
import { ApprovalModal } from "./ApprovalModal";
import { ChatList } from "./ChatList";
import { DigestNavLink } from "./DigestViews";
import { MigrationBanner } from "./MigrationBanner";
import { ProjectSwitcher } from "./ProjectTabs";
import { RunStatus } from "./RunStatus";

/** A self-update of boros waiting to apply (FIX-75): batched merges or a drain; nothing when none is due. */
function UpdateBanner() {
  const qc = useQueryClient();
  const update = useFeast().data?.update;
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<UpdateNowAnswer | null>(null);
  const line = updateLine(update);
  if (!line) return null;
  const button = updateNowButton(update, sending);
  const shown = shownAnswer(answer, update);
  const updateNow = async () => {
    if (!update?.release) return;
    // The batch on the board now: the heart starts nothing when another one is batched by the time the tap lands.
    const { applyAt } = update;
    setSending(true);
    const r = await requestUpdateNow(
      (path, body) => api<{ reply: string }>("POST", path, body),
      update.release.batch,
    );
    setAnswer({ text: r.text, applyAt });
    await qc.invalidateQueries({ queryKey: ["feast"] });
    setSending(false);
  };
  return (
    <section className="border-b border-border bg-surface px-3 py-2 text-sm text-muted" aria-label="Update">
      <div className="flex flex-wrap items-center gap-2">
        <p>{line}</p>
        {button && (
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-60"
            disabled={button.disabled}
            onClick={() => void updateNow()}
          >
            {button.label}
          </button>
        )}
      </div>
      {shown && <p className="text-xs">{shown}</p>}
    </section>
  );
}

/** "Offline since HH:MM" while boros cannot reach the internet (FIX-77); nothing while it can. */
function OfflineBanner() {
  const qc = useQueryClient();
  const live = useLive();
  const state = useQuery({
    queryKey: CONNECTIVITY_KEY,
    queryFn: () => api<ConnectivityState>("GET", CONNECTIVITY_PATH),
    refetchInterval: (query) => connectivityRefetchMs(query.state.data),
  });
  useEffect(
    () =>
      live.on((msg) => {
        const next = connectivityFrom(msg);
        if (next) qc.setQueryData(CONNECTIVITY_KEY, next);
      }),
    [live, qc],
  );
  const text = offlineBanner(state.data);
  if (!text) return null;
  return (
    <section
      className="border-b border-border bg-warning-soft px-3 py-2 text-sm text-warning"
      aria-label="Offline"
    >
      {text}
    </section>
  );
}

function Ring({ active }: { active: boolean }) {
  return <img src="/logo.svg" alt="" aria-hidden className={clsx("h-8 w-8 shrink-0", active && "coiling")} />;
}

function UsageChip() {
  const heart = useHeart();
  const [open, setOpen] = useState(false);
  const usage = heart.data?.usage ?? [];
  const main = usage.find((u) => u.runtime === heart.data?.feastRuntime) ?? usage[0];
  const pct = main?.session.usedPct;
  const label = hoursLabel(main?.session.minutes ?? null);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={clsx(
          "whitespace-nowrap rounded-full px-3 py-1 text-sm hover:text-hover transition-colors",
          pct !== null && pct !== undefined && pct >= 90
            ? "bg-warning-soft text-warning"
            : "bg-accent-soft text-accent",
        )}
        aria-expanded={open}
      >
        {`${label}: ${usageShort(main?.session)}`}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-border bg-surface p-4 text-sm shadow-lg">
          {usage.length === 0 && (
            <p className="text-muted">
              No usage reported yet. It appears after the first answer of a session.
            </p>
          )}
          {usage.map((u) => (
            <div key={u.runtime} className="mb-3 last:mb-0">
              <p className="font-semibold capitalize">{u.runtime}</p>
              <p>
                {hoursLabel(u.session.minutes)} window: {usageText(u.session)}, resets in{" "}
                {timeUntil(u.session.resetsAt)}
              </p>
              <p>
                Week: {usageText(u.weekly)}, resets in {timeUntil(u.weekly.resetsAt)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SessionLink({
  s,
  project,
  card,
  reviewerRunning,
}: {
  s: SessionInfo;
  project: string;
  card: CardStatus | undefined;
  reviewerRunning: boolean;
}) {
  const state = agentState(s, card, reviewerRunning);
  const single = useSingleRepo(project);
  return (
    <Link
      to="/p/$project/fang/$session"
      params={{ project, session: s.id }}
      className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm hover:bg-highlight [&.active]:bg-selected hover:text-hover transition-colors"
    >
      <span className="truncate">{displayCardRefs(s.title, single)}</span>
      <span className={clsx("shrink-0 text-xs", state.className)}>{state.label}</span>
    </Link>
  );
}

export function Sidebar({
  project,
  onNavigate,
}: {
  project: string | undefined;
  onNavigate?: () => void;
}): React.JSX.Element {
  const sessions = useSessions(project ?? null);
  const cards = useCards(project ?? "");
  const active = (sessions.data ?? []).filter(
    (s) => (s.kind === "fang" || s.kind === "chew" || s.kind === "rescue") && s.state !== "ended",
  );
  const item =
    "block rounded-lg px-3 py-2 transition-colors hover:bg-highlight hover:text-hover [&.active]:bg-selected [&.active]:font-semibold";
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: closes the mobile drawer after a link is followed
    <nav className="flex h-full flex-col gap-6 p-4" aria-label="Main" onClick={onNavigate}>
      {project ? (
        <>
          <ChatList project={project} sessions={sessions.data ?? []} />
          <section>
            <h2 className="px-3 pb-1 text-sm text-muted">Fangs</h2>
            {active.length === 0 ? (
              <p className="px-3 text-sm text-muted">No agent is working. Say "bite" to Boros Head.</p>
            ) : (
              active.map((s) => (
                <SessionLink
                  key={s.id}
                  s={s}
                  project={project}
                  card={cards.data?.find((c) => c.id === s.cardId)?.status}
                  reviewerRunning={active.some(
                    (o) => o.kind === "chew" && o.cardId === s.cardId && o.state === "running",
                  )}
                />
              ))
            )}
          </section>
          <div className="flex flex-col gap-1">
            <Link to="/p/$project/trail" params={{ project }} className={item}>
              Trail
            </Link>
            <Link to="/p/$project/activity" params={{ project }} className={item}>
              Activity
            </Link>
            <Link to="/p/$project/incidents" params={{ project }} className={item}>
              Incidents
            </Link>
            <DigestNavLink project={project} className={item} />
            <Link to="/p/$project/board" params={{ project }} className={item}>
              Board
            </Link>
          </div>
        </>
      ) : null}
      <div className="mt-auto flex flex-col gap-1">
        <Link to="/new" className={item}>
          New project
        </Link>
        <Link to="/feast" className={item}>
          Feast
        </Link>
        <Link to="/prey" className={item}>
          Prey
        </Link>
        <Link to="/approvals" className={item}>
          Approvals
        </Link>
        <Link to="/inbox" className={item}>
          Notifications
        </Link>
        <Link to="/ai" className={item}>
          AI
        </Link>
        <Link to="/settings" className={item}>
          Settings
        </Link>
      </div>
    </nav>
  );
}

export function Shell() {
  // Always a project once one exists: the one in the address, else the last used (never "all projects").
  const project = useCurrentProject();
  const heart = useHeart();
  const sessions = useSessions(project ?? null);
  const [drawer, setDrawer] = useState(false);
  const running = (sessions.data ?? []).some((s) => s.kind === "fang" && s.state === "running");
  const router = useRouter();
  const main = useRef<HTMLElement>(null);
  // The router only resets the window's scroll, and pages scroll inside <main>.
  useEffect(
    () =>
      router.subscribe("onRendered", (e) => {
        if (e.pathChanged && !keepsScroll(e.fromLocation?.pathname, e.toLocation.pathname))
          main.current?.scrollTo(0, 0);
      }),
    [router],
  );
  const unreadCount = heart.data?.unread ?? 0;
  // Every pending item across chats, and lick all interviews waiting for an answer only the user can give.
  const approvals =
    pendingTotal(heart.data?.approvals ?? [], heart.data?.pendingActions ?? []) +
    (heart.data?.interviewsWaiting ?? 0);
  // A message in a chat that is not on screen marks it unread.
  const live = useLive();
  useEffect(
    () =>
      live.on((msg) => {
        if (msg.type === "chat.message") unread.onMessage(msg.message.sessionId, msg.message.role);
      }),
    [live],
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          className="rounded-lg p-1 md:hidden hover:text-hover transition-colors"
          onClick={() => setDrawer(true)}
          aria-label="Open menu"
        >
          <Ring active={running} />
        </button>
        <span className="hidden md:block">
          <Ring active={running} />
        </span>
        <RunStatus project={project} />
        <ProjectSwitcher current={project} />
        <div className="ml-auto flex items-center gap-2">
          {approvals > 0 && (
            <Link
              to="/approvals"
              className="rounded-full bg-warning-soft px-3 py-1 text-sm text-warning hover:text-hover transition-colors"
            >
              {approvals} to approve
            </Link>
          )}
          <UsageChip />
          <Link
            to="/inbox"
            className="relative rounded-full px-2 py-1 text-sm hover:bg-highlight hover:text-hover transition-colors"
            aria-label={`Notifications, ${unreadCount} unread`}
          >
            Inbox
            {unreadCount > 0 && (
              <span className="ml-1 rounded-full bg-accent px-1.5 text-xs text-on-accent">{unreadCount}</span>
            )}
          </Link>
        </div>
      </header>
      <OfflineBanner />
      <MigrationBanner />
      <ApprovalModal />
      <UpdateBanner />

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-border bg-surface md:block">
          <Sidebar project={project} />
        </aside>
        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-text/30 hover:text-hover transition-colors"
              onClick={() => setDrawer(false)}
              aria-label="Close menu"
            />
            <aside className="absolute inset-y-0 left-0 w-72 overflow-y-auto bg-surface shadow-xl">
              <Sidebar project={project} onNavigate={() => setDrawer(false)} />
            </aside>
          </div>
        )}
        {/* The only part that scrolls. `relative` keeps absolutely positioned content from stretching the document. */}
        <main ref={main} className="relative min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>

      <nav
        className="flex border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
        aria-label="Sections"
      >
        {project ? (
          <>
            <Link
              to="/p/$project"
              params={{ project }}
              activeOptions={{ exact: true }}
              className="flex-1 py-3 text-center text-sm [&.active]:font-semibold [&.active]:text-accent hover:text-hover transition-colors"
            >
              Chat
            </Link>
            <Link
              to="/p/$project/board"
              params={{ project }}
              className="flex-1 py-3 text-center text-sm [&.active]:font-semibold [&.active]:text-accent hover:text-hover transition-colors"
            >
              Board
            </Link>
          </>
        ) : (
          <Link
            to="/"
            activeOptions={{ exact: true }}
            className="flex-1 py-3 text-center text-sm [&.active]:font-semibold [&.active]:text-accent hover:text-hover transition-colors"
          >
            Chat
          </Link>
        )}
        <Link
          to="/feast"
          className="flex-1 py-3 text-center text-sm [&.active]:font-semibold [&.active]:text-accent hover:text-hover transition-colors"
        >
          Feast
        </Link>
        <Link
          to="/projects"
          className="flex-1 py-3 text-center text-sm [&.active]:font-semibold [&.active]:text-accent hover:text-hover transition-colors"
        >
          Projects
        </Link>
      </nav>
    </div>
  );
}
