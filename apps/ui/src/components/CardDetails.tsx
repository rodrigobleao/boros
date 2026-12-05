import { BacklogLane, type Card, CardDetails } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  cardActions,
  cardSections,
  changesCardDetails,
  type Field,
  isOutsideTap,
  liveFields,
} from "../lib/card-details";
import { checkEdit, editFields, editForm, isEditable, LANE_LABEL, saveCardEdit } from "../lib/card-edit";
import { useLive } from "../lib/hooks";
import { askHeadToEdit, lickCard } from "../lib/lick";
import { retryCard } from "../lib/retry";

const PRIMARY =
  "relative rounded-lg bg-accent px-3 py-1 text-on-accent disabled:opacity-50 hover:bg-accent-hover transition-colors";

const SECONDARY =
  "relative rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors";

const INPUT = "w-full rounded-lg border border-border bg-input px-3 py-2";

/** The buttons of a card for its status, with the errors of those that report one. */
export function CardActions({
  project,
  card,
  onBite,
  onApprove,
  onEdit,
}: {
  project: string;
  card: Card;
  onBite: () => void;
  onApprove: () => void;
  /** Given by the modal: shows 'Edit' on the cards that can be edited. */
  onEdit?: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const lick = useMutation({
    mutationFn: () =>
      lickCard(project, card, {
        request: api,
        openChat: () => navigate({ to: "/p/$project", params: { project } }),
      }),
  });
  // The card is not moved here: it leaves Blocked when the heart's update refreshes the board.
  const retry = useMutation({
    mutationFn: () =>
      retryCard(project, card.id, { confirm: (question) => window.confirm(question), request: api }),
    onSuccess: (sent) => (sent ? qc.invalidateQueries({ queryKey: ["cards", project] }) : undefined),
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
                  disabled={lick.isPending}
                  onClick={() => lick.mutate()}
                  className={PRIMARY}
                >
                  Lick this
                </button>
              );
            case "bite":
              return (
                <button key={action} type="button" onClick={onBite} className={PRIMARY}>
                  Bite this
                </button>
              );
            case "approve":
              return (
                <button
                  key={action}
                  type="button"
                  onClick={onApprove}
                  className="relative rounded-lg bg-warning px-3 py-1 text-on-warning hover:bg-accent-hover transition-colors"
                >
                  Approve merge
                </button>
              );
            case "retry":
              return (
                <button
                  key={action}
                  type="button"
                  disabled={retry.isPending}
                  onClick={() => retry.mutate()}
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
          <button type="button" onClick={onEdit} className={SECONDARY}>
            Edit
          </button>
        )}
      </div>
      {retry.error && (
        <p role="alert" className="mt-2 text-danger">
          Could not retry: {retry.error.message}
        </p>
      )}
      {lick.error && (
        <p role="alert" className="mt-2 text-danger">
          Could not lick: {lick.error.message}
        </p>
      )}
    </>
  );
}

/** The card's live state, refreshed whenever the heart pushes an update that may have changed it. */
function useCardDetails(project: string, id: string) {
  const qc = useQueryClient();
  const live = useLive();
  const details = useQuery({
    queryKey: ["card-details", project, id],
    queryFn: async () => CardDetails.parse(await api("GET", `/api/cards/${project}/${id}`)),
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
function CardEditForm({ project, card, onDone }: { project: string; card: Card; onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState(() => editForm(card));
  const save = useMutation({
    mutationFn: () => saveCardEdit(project, card, form, api),
    // The form closes once the board holds the updated card.
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["cards", project] }),
        qc.invalidateQueries({ queryKey: ["card-details", project, card.id] }),
      ]);
      onDone();
    },
  });
  const askHead = useMutation({
    mutationFn: () =>
      askHeadToEdit(project, card.id, {
        request: api,
        openChat: () => navigate({ to: "/p/$project", params: { project } }),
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
        if (problems.length === 0 && !save.isPending) save.mutate();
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
      {fields.includes("tokenBudget") && (
        <label className="flex flex-col gap-1">
          <span className="text-muted">Token budget</span>
          <input
            value={form.tokenBudget}
            onChange={(e) => change({ tokenBudget: e.target.value })}
            inputMode="numeric"
            className={INPUT}
          />
        </label>
      )}
      {fields.includes("priorityCritical") && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.priorityCritical}
            onChange={(e) => change({ priorityCritical: e.target.checked })}
            className="accent-accent"
          />
          Critical priority
        </label>
      )}
      {problems.length > 0 && (
        <ul role="alert" className="text-danger">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {save.error && (
        <p role="alert" className="text-danger">
          Could not save: {save.error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={problems.length > 0 || save.isPending} className={PRIMARY}>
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
  onClose,
  onBite,
  onApprove,
}: {
  project: string;
  card: Card;
  startEditing?: boolean;
  onClose: () => void;
  onBite: () => void;
  onApprove: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const details = useCardDetails(project, card.id);
  // The card as it was when editing started; null while viewing.
  const [editing, setEditing] = useState<Card | null>(() => (startEditing && isEditable(card) ? card : null));
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open) dialog?.showModal();
    return () => dialog?.close();
  }, []);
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
      className="m-0 h-dvh max-h-none w-full max-w-none bg-surface p-0 text-sm text-text backdrop:bg-shadow sm:m-auto sm:h-fit sm:max-h-[85vh] sm:max-w-2xl sm:rounded-xl sm:border sm:border-border"
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        <header className="flex items-start gap-3 border-b border-border p-4">
          <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold break-words">
            {card.id} · {card.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
          >
            ✕
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {editing ? (
            <CardEditForm project={project} card={editing} onDone={() => setEditing(null)} />
          ) : (
            <>
              <section className="mb-4">
                <h3 className="mb-2 font-semibold">Live state</h3>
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
                {details.data && <Fields fields={liveFields(details.data)} />}
              </section>
              {cardSections(card).map((s) => (
                <section key={s.title} className="mb-4 last:mb-0">
                  <h3 className="mb-2 font-semibold">{s.title}</h3>
                  <Fields fields={s.fields} />
                </section>
              ))}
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
            {f.href ? (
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
