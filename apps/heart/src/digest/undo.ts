import {
  type Card,
  cardPriority,
  type OperatorAction,
  type OperatorResult,
  type Project,
  type UndoEntry,
  withPriorityChange,
} from "@boros/shared";
import type { UndoLog, UndoRecord } from "./undo-log";

/** What undoing needs from the heart: reading cards and changing them as a head action would. */
export interface UndoDeps {
  log: UndoLog;
  project: (slug: string) => Project;
  findCard: (project: Project, id: string) => Promise<Card>;
  /** Whether a fang runs the card right now. */
  running: (project: Project, card: Card) => boolean;
  /** Cancel the card; a running one stops at its next step and its work stays on its branch. */
  cancel: (project: Project, card: Card, reason: string) => Promise<void>;
  /** Rewrite the card's issue (title, body, labels) from `card`. */
  restore: (project: Project, card: Card) => Promise<void>;
  /**
   * Put a cancelled card back to work: a backlog card back in its lane, any other Ready again, continuing on its
   * branch when it has one. `before` is the card as it was when it was cancelled.
   */
  retry: (project: Project, card: Card, before: Card | null, reason: string) => Promise<void>;
  /** Move the card to a status no fang is needed for; a closed issue is reopened. */
  setStatus: (project: Project, card: Card, status: Card["status"]) => Promise<void>;
  comment: (project: Project, card: Card, body: string) => Promise<void>;
  /**
   * Send the sweep item a promote or drop ended back to the sweep ledger (HEART-126); resolves with what it did, in one
   * line. Absent: sweep items cannot be undone.
   */
  reopenSweepItem?: (entry: UndoEntry) => string;
  /**
   * Run an operator action without auditing it (HEART-77): an undo is recorded on the entry it takes back. Absent:
   * operator actions cannot be undone.
   */
  operate?: (action: OperatorAction) => Promise<OperatorResult>;
  /** Take back a memory action: resolves with what it did, in one line. Absent: memory actions cannot be undone. */
  memory?: (entry: UndoEntry) => string;
}

/** Operator actions undone by another one: eat and bask, and the interview queue's pairs (HEART-77). */
const INVERSE = {
  eat: "bask",
  bask: "eat",
  pause_interviews: "resume_interviews",
  resume_interviews: "pause_interviews",
  skip_interview: "requeue_interview",
  requeue_interview: "skip_interview",
} as const;

/** The operator action that takes back an entry, or null when the entry is no invertible operator action. */
export function inverseAction(entry: UndoEntry): OperatorAction | null {
  if (!(entry.action in INVERSE)) return null;
  const action = INVERSE[entry.action as keyof typeof INVERSE];
  const reason = `The user undid ${entry.id}: ${entry.summary}`;
  return action === "skip_interview" || action === "requeue_interview"
    ? { action, project: entry.project, card: entry.card, reason }
    : { action, project: entry.project, reason };
}

/** Statuses a card can hold with no fang running it. */
const IDLE = new Set<Card["status"]>(["backlog", "ready", "blocked"]);

/** Statuses of a card no fang has started. */
const NOT_STARTED = new Set<Card["status"]>(["backlog", "ready"]);

/**
 * Take back a head action from the undo log (ADR 0026). A create or promote whose card has not started is undone
 * exactly (the card is cancelled, or goes back to its backlog lane with its previous issue body); once the card
 * started, it is cancelled and its work stays on its branch. Resolves with the undone entry.
 */
export async function undoAction(d: UndoDeps, id: string): Promise<UndoEntry> {
  const record = d.log.get(id);
  if (!record) throw new Error(`no undo entry ${id}`);
  const { entry, before } = record;
  if (entry.undoneAt) throw new Error(`${id} was already undone: ${entry.undoNote ?? ""}`);
  if (!entry.undoable)
    throw new Error(
      entry.action === "reply_fang"
        ? `${id} (${entry.action}) cannot be undone: a reply to a fang stays sent`
        : entry.action === "reply_reviewer"
          ? `${id} (${entry.action}) cannot be undone: a reply to a reviewer stays sent`
          : `${id} (${entry.action}) cannot be undone`,
    );
  const inverse = inverseAction(entry);
  if (inverse) {
    if (!d.operate) throw new Error(`${id} (${entry.action}) cannot be undone here`);
    const result = await d.operate(inverse);
    if (!result.ok) throw new Error(`${id} cannot be undone: ${result.refused}`);
    return d.log.markUndone(id, result.changes);
  }
  const reopen = (): string => {
    if (!d.reopenSweepItem) throw new Error(`${id} (${entry.action}) cannot be undone here`);
    return d.reopenSweepItem(entry);
  };
  // A dropped sweep item has no card to change: it only goes back to the ledger.
  if (entry.action === "drop_sweep_item") return d.log.markUndone(id, reopen());
  if (entry.action === "remember" || entry.action === "update" || entry.action === "forget") {
    if (!d.memory) throw new Error(`${id} (${entry.action}) cannot be undone here`);
    return d.log.markUndone(id, d.memory(entry));
  }
  if (entry.action === "set_priority") return d.log.markUndone(id, await undoPriorities(d, record));
  const project = d.project(entry.project);
  const card = await d.findCard(project, entry.card);
  const reason = `The user undid ${id}: ${entry.summary}`;
  const started = !NOT_STARTED.has(card.status) || d.running(project, card);
  const cancel = async (): Promise<string> => {
    if (card.status === "done") throw new Error(`${card.id} is already merged: ${id} cannot be undone`);
    if (card.status === "cancelled") return `${card.id} was already cancelled.`;
    await d.cancel(project, card, reason);
    return started
      ? `${card.id} had started: it was cancelled and its work stays on its branch.`
      : `${card.id} was cancelled.`;
  };
  let note: string;
  switch (entry.action) {
    case "create_cards":
    case "retry_card":
      note = await cancel();
      break;
    case "promote_card": {
      if (started || !before) {
        note = await cancel();
        break;
      }
      await d.restore(project, { ...before, issue: card.issue ?? before.issue });
      await d.comment(
        project,
        card,
        `### boros returned this card to the ${before.backlog ?? "near-term"} backlog\n\n${reason}`,
      );
      note = `${card.id} is back in the ${before.backlog ?? "near-term"} backlog.`;
      break;
    }
    case "update_card": {
      if (!before) throw new Error(`${id} kept no previous fields`);
      if (card.status === "done" || card.status === "cancelled")
        throw new Error(`${card.id} is already ${card.status}: ${id} cannot be undone`);
      // The previous fields of a backlog card would leave a planned one without scope or criteria, and back.
      if ((before.status === "backlog") !== (card.status === "backlog"))
        throw new Error(
          before.status === "backlog"
            ? `${card.id} left the backlog since ${id}: undo its promotion first`
            : `${card.id} is back in the backlog since ${id}: ${id} cannot be undone`,
        );
      await d.restore(project, { ...before, status: card.status, issue: card.issue ?? before.issue });
      await d.comment(project, card, `### boros restored this card's previous fields\n\n${reason}`);
      note = `${card.id}'s previous fields are restored.`;
      break;
    }
    case "cancel_card": {
      if (card.status !== "cancelled") throw new Error(`${card.id} is ${card.status}, not cancelled`);
      await d.retry(project, card, before, reason);
      note =
        before?.status === "backlog"
          ? `${card.id} is back in the ${before.backlog ?? "near-term"} backlog.`
          : `${card.id} is back in Ready.`;
      break;
    }
    case "close_card": {
      if (card.status !== "done") throw new Error(`${card.id} is ${card.status}, not done`);
      if (!before) throw new Error(`${id} kept no previous status`);
      // A status that needs a fang would strand the card: its fang stopped when it was closed.
      if (IDLE.has(before.status)) {
        await d.setStatus(project, card, before.status);
        note = `${card.id} is ${before.status} again.`;
      } else {
        await d.retry(project, card, before, reason);
        note = `${card.id} is back in Ready.`;
      }
      await d.comment(project, card, `### boros reopened this card\n\n${reason}\n\n${note}`);
      break;
    }
    // The card a sweep item became is cancelled first: a merged one keeps the item promoted.
    case "promote_sweep_item":
      note = `${await cancel()} ${reopen()}`;
      break;
    case "reply_fang":
    case "reply_reviewer":
    case "bite":
    case "resume_quota":
    // Heart actions (HEART-157): listed without undo.
    case "restart_heart":
    case "update_heart":
    case "run_doctor":
    case "set_setting":
    // Taken back by their inverse above.
    case "eat":
    case "bask":
    case "pause_interviews":
    case "resume_interviews":
    case "skip_interview":
    case "requeue_interview":
      throw new Error(`${id} cannot be undone`);
  }
  return d.log.markUndone(id, note);
}

/**
 * Undo a set_priority (HEART-136): every card it changed gets back its previous priority and rank, whatever its status
 * now, with its other fields as they are. A card that has since been closed keeps its values. Resolves with the note.
 */
async function undoPriorities(d: UndoDeps, { entry, befores }: UndoRecord): Promise<string> {
  if (befores.length === 0) throw new Error(`${entry.id} kept no previous priorities`);
  const project = d.project(entry.project);
  const reason = `The user undid ${entry.id}: ${entry.summary}`;
  const restored: string[] = [];
  const kept: string[] = [];
  for (const before of befores) {
    const card = await d.findCard(project, before.id);
    if (card.status === "done" || card.status === "cancelled") {
      kept.push(`${card.id} (${card.status})`);
      continue;
    }
    const previous = withPriorityChange(card, { priority: cardPriority(before), rank: before.rank ?? null });
    await d.restore(project, previous);
    await d.comment(project, card, `### boros restored this card's previous priority\n\n${reason}`);
    restored.push(`${card.id} ${previous.priority}${previous.rank ? ` · rank ${previous.rank}` : ""}`);
  }
  const back = restored.length > 0 ? `Previous priorities restored: ${restored.join(", ")}.` : "";
  const left = kept.length > 0 ? ` Left as they are: ${kept.join(", ")}.` : "";
  return `${back}${left}`.trim();
}
