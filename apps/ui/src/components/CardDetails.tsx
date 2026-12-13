import { BacklogLane, type Card, CardAttempts, CardCost, CardDetails, CardPriority } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { type AttemptView, cardAttemptView } from "../lib/attempt-state";
import { modelChip } from "../lib/bite-model";
import { retryBlocked, saveEdit } from "../lib/board-actions";
import { useOptimisticBoard } from "../lib/board-react";
import {
  cardActions,
  cardSections,
  changesCardDetails,
  type Field,
  isOutsideTap,
  liveFields,
} from "../lib/card-details";
import {
  checkEdit,
  editFields,
  editForm,
  isEditable,
  LANE_LABEL,
  PRIORITY_LABEL,
  PRIORITY_OPTIONS,
} from "../lib/card-edit";
import { type CardTab, startTab } from "../lib/card-history";
import { cardChatLinks } from "../lib/chats";
import { DIALOG_BODY, DIALOG_COLUMN, WIDE_DIALOG } from "../lib/dialog-layout";
import { useLive } from "../lib/hooks";
import { askHeadToEdit, lickCard } from "../lib/lick";
import { useCardRef, useSingleRepo } from "../lib/project";
import { BiteSplit, ModelChip } from "./BiteSplit";
import { CardHistory } from "./CardHistory";
import { CardTimeline } from "./CardTimeline";
import { RiskChip } from "./RiskChip";

const PRIMARY =
  "relative rounded-lg bg-accent px-3 py-1 text-on-accent disabled:opacity-50 hover:bg-accent-hover transition-colors";

const SECONDARY =
  "relative rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors";

const INPUT = "w-full rounded-lg border border-border bg-input px-3 py-2";

/** Shown on a card while it waits for the heart. */
export function Loader({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center">
      <span
        aria-hidden="true"
        className="size-4 animate-spin rounded-full border-2 border-accent border-t-transparent"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** The red bar with why changes of this project's board were rolled back. */
export function BoardNotices({ project }: { project: string }) {
  const { board } = useOptimisticBoard();
  const notices = board.notices(project);
  if (notices.length === 0) return null;
  return (
    <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-danger">
      <ul className="flex-1">
        {notices.map((n) => (
          <li key={n.cardId}>{n.text}</li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => board.dismiss(project)}
        aria-label="Dismiss"
        className="rounded px-1 hover:text-hover transition-colors"
      >
        ×
      </button>
    </div>
  );
}

/** Whether a card still waits for the heart to report a change the user asked for. */
function useIsPending(project: string, cardId: string): boolean {
  const { board } = useOptimisticBoard();
  return board.changes(project).some((c) => c.cardId === cardId);
}

/** The buttons of a card for its status, with the errors of those that report one. */
export function CardActions({
  project,
  card,
  onBite,
  onApprove,
  onEdit,
  onLogs,
  onLeave,
}: {
  project: string;
  card: Card;
  onBite: () => void;
  onApprove: () => void;
  /** Given by the modal: shows 'Edit' on the cards that can be edited. */
  onEdit?: () => void;
  /** Given by the board for a card that ran: shows 'Logs', which opens the History tab. */
  onLogs?: () => void;
  /** Called when an action takes the user to a chat, so a modal over a chat gets out of the way. */
  onLeave?: () => void;
}) {
  const navigate = useNavigate();
  const optimistic = useOptimisticBoard();
  const pending = useIsPending(project, card.id);
  const single = useSingleRepo(project);
  const lick = useMutation({
    mutationFn: () =>
      lickCard(
        project,
        card,
        {
          request: api,
          openChat: () => {
            onLeave?.();
            return navigate({ to: "/p/$project", params: { project } });
          },
        },
        single,
      ),
  });
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {cardActions(card).map((action) => {
          switch (action) {
            case "lick":
              return (
                <button
                  key={action}
                  type="button"
                  disabled={pending || lick.isPending}
                  onClick={() => lick.mutate()}
                  className={PRIMARY}
                >
                  Lick this
                </button>
              );
            case "bite":
              return (
                <BiteSplit
                  key={action}
                  project={project}
                  cardId={card.id}
                  pending={pending}
                  onBite={onBite}
                  className={PRIMARY}
                />
              );
            case "approve":
              return (
                <button
                  key={action}
                  type="button"
                  disabled={pending}
                  onClick={onApprove}
                  className="relative rounded-lg bg-warning px-3 py-1 text-on-warning disabled:opacity-50 hover:bg-accent-hover transition-colors"
                >
                  Approve merge
                </button>
              );
            case "retry":
              return (
                <button
                  key={action}
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    void retryBlocked(optimistic, project, card.id, (question) => window.confirm(question))
                  }
                  className={PRIMARY}
                >
                  Retry
                </button>
              );
            case "github":
              return (
                <a
                  key={action}
                  href={card.issue?.url}
                  target="_blank"
                  rel="noreferrer"
                  className="relative rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
                >
                  GitHub
                </a>
              );
            default:
              return action satisfies never;
          }
        })}
        {onEdit && isEditable(card) && (
          <button type="button" disabled={pending} onClick={onEdit} className={SECONDARY}>
            Edit
          </button>
        )}
        {onLogs && (
          <button type="button" onClick={onLogs} aria-haspopup="dialog" className={SECONDARY}>
            Logs
          </button>
        )}
      </div>
      {lick.error && (
        <p role="alert" className="mt-2 text-danger">
          Could not lick: {lick.error.message}
        </p>
      )}
    </>
  );
}

/**
 * What each card's agent attempt is doing now (HEART-124), shared by the board and the card modal. Polled: a stall
 * is the supervision's reading of time passing, which no event announces.
 */
export function useCardAttempts(project: string) {
  return useQuery({
    queryKey: ["attempts", project],
    queryFn: async () =>
      CardAttempts.parse(await api("GET", `/api/projects/${encodeURIComponent(project)}/attempts`)),
    refetchInterval: 15_000,
  });
}

/** A card's attempt state: a dot and its label, with what it means as the tooltip. */
export function AttemptChip({ view }: { view: AttemptView }) {
  return (
    <span title={view.detail} className={clsx("inline-flex items-center gap-1", view.className)}>
      <span aria-hidden="true" className={clsx("size-2 rounded-full", view.dot)} />
      <span>{view.label}</span>
      <span className="sr-only">: {view.detail}</span>
    </span>
  );
}

/** What the card actually cost so far, per phase. */
function useCardCost(project: string, id: string) {
  return useQuery({
    queryKey: ["card-cost", project, id],
    queryFn: async () =>
      CardCost.parse(
        await api("GET", `/api/usage/cards/${encodeURIComponent(project)}/${encodeURIComponent(id)}`),
      ),
    refetchInterval: 60_000,
  });
}

/** The card's live state, refreshed whenever the heart pushes an update that may have changed it. */
function useCardDetails(project: string, id: string) {
  const qc = useQueryClient();
  const live = useLive();
  const details = useQuery({
    queryKey: ["card-details", project, id],
    queryFn: async () =>
      CardDetails.parse(
        await api("GET", `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(id)}`),
      ),
    refetchInterval: 60_000,
  });
  const fang = details.data?.fang ?? null;
  useEffect(
    () =>
      live.on((msg) => {
        if (changesCardDetails(msg, project, fang))
          void qc.invalidateQueries({ queryKey: ["card-details", project, id] });
      }),
    [live, qc, project, id, fang],
  );
  return details;
}

/**
 * Edits a backlog or Ready card. `card` is the card as it was when editing started: only what the user changed from
 * it is sent, so an update arriving meanwhile is not overwritten.
 */
function CardEditForm({
  project,
  card,
  onDone,
  onLeave,
}: {
  project: string;
  card: Card;
  onDone: () => void;
  onLeave?: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const optimistic = useOptimisticBoard();
  const [form, setForm] = useState(() => editForm(card));
  // The form closes at once: the card already shows the new values, and the red bar reports a refusal.
  const save = () => {
    void saveEdit(optimistic, project, card, form).then(() =>
      qc.invalidateQueries({ queryKey: ["card-details", project, card.id] }),
    );
    onDone();
  };
  const askHead = useMutation({
    mutationFn: () =>
      askHeadToEdit(project, card.id, {
        request: api,
        openChat: () => {
          onLeave?.();
          return navigate({ to: "/p/$project", params: { project } });
        },
      }),
  });
  const { problems } = checkEdit(card, form);
  const fields = editFields(card);
  const change = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (problems.length === 0) save();
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-muted">Title</span>
        <input value={form.title} onChange={(e) => change({ title: e.target.value })} className={INPUT} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-muted">Description</span>
        <textarea
          value={form.description}
          onChange={(e) => change({ description: e.target.value })}
          rows={6}
          className={INPUT}
        />
      </label>
      {fields.includes("lane") && (
        <label className="flex flex-col gap-1">
          <span className="text-muted">Lane</span>
          <select
            value={form.lane}
            onChange={(e) => change({ lane: BacklogLane.parse(e.target.value) })}
            className={INPUT}
          >
            {BacklogLane.options.map((lane) => (
              <option key={lane} value={lane}>
                {LANE_LABEL[lane]}
              </option>
            ))}
          </select>
        </label>
      )}
      {fields.includes("priority") && (
        <label className="flex flex-col gap-1">
          <span className="text-muted">Priority</span>
          <select
            value={form.priority}
            onChange={(e) => change({ priority: CardPriority.parse(e.target.value) })}
            className={INPUT}
          >
            {PRIORITY_OPTIONS.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </label>
      )}
      {fields.includes("rank") && (
        <label className="flex flex-col gap-1">
          <span className="text-muted">Rank (optional, 1 first)</span>
          <input
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={form.rank}
            onChange={(e) => change({ rank: e.target.value })}
            className={INPUT}
          />
        </label>
      )}
      {problems.length > 0 && (
        <ul role="alert" className="text-danger">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={problems.length > 0} className={PRIMARY}>
          Save
        </button>
        <button type="button" onClick={onDone} className={SECONDARY}>
          Cancel
        </button>
        <button
          type="button"
          disabled={askHead.isPending}
          onClick={() => askHead.mutate()}
          className="ml-auto text-link underline hover:text-hover disabled:opacity-50 transition-colors"
        >
          Ask the head
        </button>
      </div>
      <p className="text-muted">Acceptance criteria, write scope and dependencies change through the head.</p>
      {askHead.error && (
        <p role="alert" className="text-danger">
          Could not ask the head: {askHead.error.message}
        </p>
      )}
    </form>
  );
}

/** Everything about a card: its fields, its live state and its actions. Full screen when narrow. */
export function CardDetailsModal({
  project,
  card,
  startEditing = false,
  logs = false,
  onClose,
  onLeave,
  onBite,
  onApprove,
}: {
  project: string;
  card: Card;
  startEditing?: boolean;
  /** Opens on the History tab. */
  logs?: boolean;
  onClose: () => void;
  onLeave?: () => void;
  onBite: () => void;
  onApprove: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const details = useCardDetails(project, card.id);
  const cost = useCardCost(project, card.id);
  const attempts = useCardAttempts(project);
  const attempt = cardAttemptView(attempts.data, card.id);
  const pending = useIsPending(project, card.id);
  // The card as it was when editing started; null while viewing.
  const [editing, setEditing] = useState<Card | null>(() => (startEditing && isEditable(card) ? card : null));
  const [tab, setTab] = useState<CardTab>(() => startTab(logs));
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open) dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const shown = useCardRef(project);
  const singleRepo = useSingleRepo(project);
  const titleId = `card-${card.id}-title`;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard closes a modal dialog with Esc (onClose)
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Esc closes the dialog natively. The event arrives later, so one from a dialog reopened meanwhile is stale.
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      onClick={(e) => {
        if (isOutsideTap(e)) onClose();
      }}
      className={WIDE_DIALOG}
    >
      <div className={DIALOG_COLUMN}>
        <header className="flex items-start gap-3 border-b border-border p-4">
          <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold break-words">
            {shown(card.id)} · {card.title}
          </h2>
          {pending && <Loader label={`Waiting for the heart on ${shown(card.id)}`} />}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
          >
            ✕
          </button>
        </header>
        <div className={DIALOG_BODY}>
          {/* A modal covers the board's own bar. */}
          <BoardNotices project={project} />
          {editing ? (
            <CardEditForm
              project={project}
              card={editing}
              onDone={() => setEditing(null)}
              onLeave={onLeave}
            />
          ) : (
            <>
              <div role="tablist" aria-label="Card views" className="mb-3 flex gap-2">
                {(["details", "history", "timeline"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={clsx(
                      "rounded-lg border px-3 py-1 capitalize transition-colors hover:text-hover hover:border-hover",
                      tab === t ? "border-accent text-text" : "border-border text-muted",
                    )}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {tab === "history" && <CardHistory project={project} id={card.id} />}
              {tab === "timeline" && <CardTimeline project={project} id={card.id} />}
              {tab === "details" && (
                <>
                  <section className="mb-4">
                    <h3 className="mb-2 font-semibold">Live state</h3>
                    {attempt && (
                      <p className="mb-2">
                        <span className="text-muted">Agent: </span>
                        <AttemptChip view={attempt} />
                      </p>
                    )}
                    {modelChip(card) && (
                      <p className="mb-2">
                        <span className="text-muted">Model: </span>
                        <ModelChip card={card} />
                      </p>
                    )}
                    {details.isPending && (
                      <p role="status" className="text-muted">
                        Loading…
                      </p>
                    )}
                    {details.error && (
                      <p role="alert" className="mb-2 text-danger">
                        Could not load the live state: {details.error.message}
                      </p>
                    )}
                    {details.data && <Fields fields={liveFields(details.data, cost.data)} />}
                    {details.data && (
                      <nav aria-label="Card sessions" className="mt-2 flex flex-wrap gap-3">
                        {cardChatLinks(details.data).map((l) => (
                          <Link
                            key={l.label}
                            to={l.to}
                            params={{ project, session: l.session }}
                            onClick={onClose}
                            className="text-link underline hover:text-hover"
                          >
                            {l.label}
                          </Link>
                        ))}
                      </nav>
                    )}
                  </section>
                  {cardSections(card, singleRepo).map((s) => (
                    <section key={s.title} className="mb-4 last:mb-0">
                      <h3 className="mb-2 font-semibold">{s.title}</h3>
                      <Fields fields={s.fields} />
                    </section>
                  ))}
                </>
              )}
            </>
          )}
        </div>
        <footer
          className={clsx(
            "border-t border-border px-4 pt-2 pb-4",
            (editing || !cardActions(card).length) && "hidden",
          )}
        >
          <CardActions
            project={project}
            card={card}
            onBite={onBite}
            onApprove={onApprove}
            onEdit={() => setEditing(card)}
            onLeave={onLeave}
          />
        </footer>
      </div>
    </dialog>
  );
}

function Fields({ fields }: { fields: Field[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
      {fields.map((f) => (
        <div key={f.label} className="contents">
          <dt className="text-muted">{f.label}</dt>
          <dd className="mb-1 min-w-0 whitespace-pre-wrap break-words sm:mb-0">
            {f.risk ? (
              <RiskChip risk={f.risk} />
            ) : f.href ? (
              <a
                href={f.href}
                target="_blank"
                rel="noreferrer"
                className="text-link underline hover:text-hover"
              >
                {f.values.join(", ")}
              </a>
            ) : f.values.length > 1 ? (
              <ul className="list-disc pl-4">
                {f.values.map((v, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: plain lines, never reordered; they may repeat
                  <li key={i}>{v}</li>
                ))}
              </ul>
            ) : (
              f.values[0]
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
