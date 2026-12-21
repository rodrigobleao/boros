import { type CardAttempt, CardAttempts, displayCardRefs, type SessionInfo } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { api } from "../lib/api";
import { useCards, useHeart, useSessions } from "../lib/hooks";
import { useSingleRepo } from "../lib/project";
import { agentState, localTime, sidebarActivity } from "../lib/status";

const row =
  "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm hover:bg-highlight [&.active]:bg-selected hover:text-hover transition-colors";

function FangLink({
  project,
  session,
  children,
}: {
  project: string;
  session: SessionInfo;
  children: React.ReactNode;
}) {
  return (
    <Link to="/p/$project/fang/$session" params={{ project, session: session.id }} className={row}>
      {children}
    </Link>
  );
}

/**
 * The sidebar's running work, drawn from the same cards as the board: one line per card in "In progress"
 * or "In review" with its real phase and, folded under it, the card's other sessions; then boros's own tasks that
 * belong to no card. Pure over its props, so it renders the same story the board tells.
 */
export function SidebarActivityView({
  project,
  sessions,
  cards,
  attempts,
  quotaResetsAt,
}: {
  project: string;
  sessions: readonly SessionInfo[];
  cards: ReadonlyArray<Parameters<typeof sidebarActivity>[1][number]>;
  attempts?: readonly CardAttempt[];
  quotaResetsAt?: string | null;
}): React.JSX.Element {
  const single = useSingleRepo(project);
  const { cards: lines, tasks } = sidebarActivity(sessions, cards, { attempts, quotaResetsAt });
  return (
    <>
      <section>
        <h2 className="px-3 pb-1 text-sm text-muted">Fangs</h2>
        {lines.length === 0 ? (
          <p className="px-3 text-sm text-muted">No agent is working. Say "bite" to Boros Head.</p>
        ) : (
          lines.map((line) => (
            <div key={line.cardId}>
              {line.session ? (
                <FangLink project={project} session={line.session}>
                  <span className="truncate">{displayCardRefs(line.title, single)}</span>
                  <span className={clsx("shrink-0 text-xs", line.phase.className)}>{line.phase.label}</span>
                </FangLink>
              ) : (
                <div className={row}>
                  <span className="truncate">{displayCardRefs(line.title, single)}</span>
                  <span className={clsx("shrink-0 text-xs", line.phase.className)}>{line.phase.label}</span>
                </div>
              )}
              {line.older.length > 0 && (
                <details className="px-3 text-xs text-muted">
                  <summary className="cursor-pointer">{line.older.length} more sessions</summary>
                  {line.older.map((s) => (
                    <FangLink key={s.id} project={project} session={s}>
                      <span className="truncate">{s.kind}</span>
                      <span className={clsx("shrink-0", agentState(s, undefined).className)}>
                        {agentState(s, undefined).label}
                      </span>
                    </FangLink>
                  ))}
                </details>
              )}
            </div>
          ))
        )}
      </section>
      {tasks.length > 0 && (
        <section>
          <h2 className="px-3 pb-1 text-sm text-muted">boros tasks</h2>
          {tasks.map((t) => (
            <FangLink key={t.session.id} project={project} session={t.session}>
              <span className="truncate">{t.name}</span>
              <span className="shrink-0 text-xs text-muted">since {localTime(t.startedAt)}</span>
            </FangLink>
          ))}
        </section>
      )}
    </>
  );
}

/** What the card attempts say now: the same polled reading the board uses. */
function useAttempts(project: string) {
  return useQuery({
    queryKey: ["attempts", project],
    queryFn: async () =>
      CardAttempts.parse(await api("GET", `/api/projects/${encodeURIComponent(project)}/attempts`)),
    refetchInterval: 15_000,
  });
}

export function SidebarActivity({ project }: { project: string }): React.JSX.Element {
  const sessions = useSessions(project);
  const cards = useCards(project);
  const attempts = useAttempts(project);
  const usage = useHeart().data?.usage ?? [];
  const resets = (usage[0]?.session.resetsAt ?? null) as string | null;
  return (
    <SidebarActivityView
      project={project}
      sessions={sessions.data ?? []}
      cards={cards.data ?? []}
      attempts={attempts.data}
      quotaResetsAt={resets}
    />
  );
}
