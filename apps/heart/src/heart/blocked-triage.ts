import type { Card, LoggedEvent, Project } from "@boros/shared";
import { finalRoundEnded } from "../autopilot/ladder";
import type { Heart } from "../heart";
import { headline, notice, plainReason } from "../notifications/format";
import type { CardStop } from "../pipeline/card-stops";
import { REMEDY } from "../pipeline/recovery";
import { readSplit } from "../pipeline/replan";
import { ReviewLedger, sentText, type TrackedFinding } from "../pipeline/review";
import { setFinalRound } from "../pipeline/runner/rescue-round";
import { SavedPullRequest } from "../pipeline/runner/support";
import { isLongTerm } from "../scheduler/promotion";
import { quietNote } from "./card-changes";
import { CRITERIA_CONSUMER } from "./criteria-reconcile";
import { registerHeartModule } from "./registry";

/**
 * The head's triage of blocked cards (boros#1278): a consumer of `card.status_changed` events (ADR 0072). Each newly
 * blocked card is classified by the stop that blocked it, read from the event itself (never from the card's current
 * status or its pending retry, which a due retry may have changed before this consumer runs), and gets one action:
 *
 * - **retry** on its branch with an instruction built from the stop (the open review findings, quoted), for a cause
 *   in `RETRIED_CAUSES`, bounded per card and per cause, and scheduled after a backoff through the card's automatic
 *   retry (ADR 0040);
 * - **split** with the replan routine (update_card and create_cards, HEART-114), once, when the stop shows the card's
 *   scope is too wide for one run: its first piece keeps the card's id and branch and goes back to Ready;
 * - **escalate** once to the human, naming the cause, the attempts and the options, when the bound is reached or the
 *   stop needs an irreversible step (deleting data, credentials, publishing), which triage never takes; the
 *   autopilot's ladder (ADR 0069) stays the fallback after it;
 * - **hold** a stop that needs an irreversible step the human was already told of: no action on the card, only its
 *   pending automatic retry dropped, so nothing acts on that stop;
 * - **defer**: the stop already has an automatic retry (ADR 0040), its rescue round is pending (ADR 0053), its cause
 *   is not one triage retries (its ADR 0040 plan and the ladder stand), or it was blocked by hand.
 *
 * A blocked event the criteria reconciler (#1277) resolved is the reconciler's: triage records nothing for it, and
 * decides only after the reconciler is done with the event, escalated or declined. Every action keeps the card's
 * branch and pull request; a retry and an escalation are audited in the digest with their reason, a defer only in
 * its row.
 */

/** Name of the event consumer. */
export const TRIAGE_CONSUMER = "blocked-triage";

/** Retries triage gives a card for one cause, and for all causes together. */
export const TRIAGE_RETRIES_PER_CAUSE = 2;
export const TRIAGE_RETRIES_PER_CARD = 4;
/** The wait before triage's n-th retry of a card (n from 0): 5 minutes, tripled each time, at most an hour. */
export function triageBackoffMs(n: number): number {
  return Math.min(5 * 60_000 * 3 ** Math.max(0, n), 60 * 60_000);
}
/** How long triage waits for the reconciler to be done with an event before it tries the event again. */
const RECONCILER_WAIT_MS = 30_000;
const RECONCILER_POLL_MS = 25;

/**
 * The kv prefix under which the criteria reconciler keeps the correction it decided for an event (criteria-reconcile.ts
 * PENDING), before it applies it and for good: once the reconciler's cursor passed the event, it says whether the
 * reconciler owns that occurrence.
 */
const RECONCILED = "criteria-reconcile.pending.";
/** When triage first ran on this database: older blocked events are the ladder's, never replayed into actions. */
const SINCE = "blocked-triage.since";

export const TRIAGE_ACTIONS = ["retry", "split", "escalate", "hold", "defer"] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

/** What triage decided for one blocked occurrence. */
export interface TriageDecision {
  action: TriageAction;
  /** Why, in words: the digest and the issue show it. */
  reason: string;
  /** The instruction of a retry or a split's first piece; the options of an escalation. */
  brief?: string;
}

/** The options an escalation offers when the bound is reached. */
export const BOUND_OPTIONS =
  "Options: retry the card on its branch, split it into smaller cards, or cancel it (its branch keeps the work).";
/** The options an escalation offers when the stop needs an irreversible step. */
export const IRREVERSIBLE_OPTIONS =
  "Options: take the step yourself and retry the card on its branch, narrow the card so it no longer needs it, or cancel it (its branch keeps the work).";

/** The irreversible steps triage never takes, each with what shows it in a stop reason. */
const IRREVERSIBLE: readonly { step: string; shows: RegExp }[] = [
  {
    step: "deleting data",
    shows:
      /\b(delet|drop|truncat|wip|purg|destroy|eras)\w*\b[^.\n]{0,60}\b(data|database|tables?|rows?|records?|buckets?|volumes?|backups?|accounts?|users?)\b|\bdestructive (data )?migration\b/i,
  },
  {
    step: "credentials",
    shows:
      /\b(credentials?|secrets?|passwords?|api[ -]?keys?|access tokens?|(github|npm|auth|authentication|deploy|bot) tokens?|private keys?|signing keys?|keychain)\b/i,
  },
  {
    step: "publishing",
    shows:
      /\b(publish|publishing|publishes)\b[^.\n]{0,60}\b(packages?|releases?|registry|npm|crates?|pypi|stores?|site|website|production|publicly)\b|\b(npm|pnpm|yarn|cargo|gem) publish\b|\bdeploy(ing)? to production\b/i,
  },
];

/**
 * The header of a stop the runner writes when the review ends with findings still open (`review_exhausted`): all that
 * follows it quotes those findings and their evidence. A rescue round that could not start is not one: what follows
 * that header is the error that stopped it, which may be a real need.
 */
const REVIEW_STOP = /^Review still requests changes after \d+ rounds?\b[^:\n]*:/i;

/** A passage in double quotes, straight or curly, over any number of lines. */
const QUOTE = '(?:"[^"]*"|“[^”]*”)';
/**
 * Quotations the stop attributes to something else: a reporting word (`the log says`, `evidence:`, `the finding
 * reads`) right before a quoted passage, and the quoted passages listed after it.
 */
const ATTRIBUTED_QUOTES = new RegExp(
  String.raw`\b(says?|said|reads?|shows?|showed|shown|reports?|reported|states?|stated|quot(?:es?|ed|ing)|wrote|writes|prints?|printed|evidence|findings?)\s*:?\s*${QUOTE}(?:\s*(?:,|;|\band\b|\bor\b)+\s*${QUOTE})*`,
  "gi",
);

/**
 * The words of a stop reason that say what the stop needs (#1525). Quoted review findings and evidence describe
 * code, not a need of the card, and never count:
 *
 * - a review stop keeps only its header, since the runner fills the rest with the open findings;
 * - any other stop loses only the passages it attributes to a source (`the log says "…"`).
 *
 * Everything else is the stop's own words and counts in full: a command in backticks or in quotes (`requires
 * running "npm publish"`), and a fang's own list of what is left (`Still open: publish the package`). Dropping more
 * would hide a real need, which triage must escalate (ADR 0095). Pure.
 */
function statedNeed(reason: string, cause?: string): string {
  const own = reason.trim();
  const header = cause === undefined || cause === "review_exhausted" ? REVIEW_STOP.exec(own) : null;
  return header ? header[0] : own.replace(ATTRIBUTED_QUOTES, " ");
}

/**
 * The irreversible step a stop reason asks for (deleting data, credentials, publishing), or null. `cause` is the
 * stop's cause when known: only a `review_exhausted` stop is read as a review stop. Pure.
 */
export function irreversibleStep(reason: string, cause?: string): string | null {
  const need = statedNeed(reason, cause);
  return IRREVERSIBLE.find((i) => i.shows.test(need))?.step ?? null;
}

/** What shows, in a stop reason, that the card is too wide for one run and asks to be split. */
const TOO_WIDE =
  /\bscope ?cap\b|\babove the cap\b|\b(too|very) (wide|big|large) for (one|a single|the) (run|attempt|card|cap)\b|\bsmaller cards\b|\bsplit (it|this card|the card)\b/i;

/**
 * Whether a stop shows the card's scope is too wide for the cap: it reached the attempt cap twice (ADR 0040's remedy
 * reads it as a card too big for one attempt), or its reason says so (the fang's blocked report proposing smaller
 * cards, the cap named). Pure.
 */
export function scopeTooWide(stop: Pick<CardStop, "cause" | "reason">): boolean {
  return stop.cause === "attempt_cap" || TOO_WIDE.test(stop.reason);
}

/**
 * Causes triage retries on the card's branch: a review that ended with findings still open (boros#1243), whose fix is
 * on record. Other causes keep ADR 0040's plan and the ladder until triage learns them.
 */
export const RETRIED_CAUSES: ReadonlySet<string> = new Set(["review_exhausted"]);

/** What triage knows of a card's earlier triage, per cause. */
export interface TriageHistory {
  retriesOfCause: number;
  retriesOfCard: number;
  /** Whether the card was already escalated to the human for this cause. */
  escalated: boolean;
  /** Whether the card was already escalated to the human for an irreversible step of this cause. */
  escalatedIrreversible: boolean;
  /** Whether triage already split the card. */
  split: boolean;
}

/**
 * The retry's instruction: the stop's cause and its remedy, the open findings quoted, and the criteria to check. The
 * stop reason itself stays where it is (the card's recovery), and the instruction follows it.
 */
export function retryBrief(
  card: Pick<Card, "id" | "acceptance">,
  stop: Pick<CardStop, "cause" | "reason">,
  findings: readonly TrackedFinding[],
): string {
  const remedy = (REMEDY as Record<string, string | undefined>)[stop.cause] ?? "Read the reason below.";
  const open = findings.filter((f) => f.state === "open" || f.state === "disputed");
  return [
    `boros triage (#1278): ${card.id} stopped for \`${stop.cause}\`; boros retries it on its branch, keeping its work and its pull request.`,
    "",
    remedy,
    "",
    ...(open.length > 0
      ? [
          `**Open review ${open.length === 1 ? "finding" : "findings"}** (address each one, or dispute it with a reason):`,
          ...open.map((f) => `- ${sentText(f)}`),
          "",
        ]
      : []),
    "**Acceptance criteria** (check each against the branch and finish those not met yet):",
    ...card.acceptance.map((a, i) => `${i + 1}. ${a}`),
  ].join("\n");
}

/** The instruction of a split's first piece: why the card was split, and that it keeps its branch. */
export function splitBrief(card: Pick<Card, "id">, stop: Pick<CardStop, "cause" | "reason">): string {
  return [
    `boros triage (#1296): ${card.id} stopped for \`${stop.cause}\` with a scope too wide for one run, so boros split it into smaller cards; this is its first piece, on the card's branch, keeping its work and its pull request.`,
    "",
    `It was blocked because: ${stop.reason}`,
    "",
    "Implement only this piece's acceptance criteria within its narrower write scope; its sibling pieces own the rest.",
  ].join("\n");
}

/**
 * Decide what to do with one blocked occurrence, from the stop that blocked it. Pure.
 *
 * `stop` is null for a card blocked without a stop boros recorded (by hand); `rescuePending` says that its
 * review_exhausted stop still waits for its one rescue round; `alreadySplit` that the card is a piece of a split.
 *
 * An irreversible step comes first: triage never acts on it, whatever else the stop allows, and escalates once. A
 * scope too wide for one run comes before ADR 0040's automatic retry, which would only run the same width again.
 */
export function classify(input: {
  card: Pick<Card, "id" | "acceptance">;
  stop: Pick<CardStop, "cause" | "reason" | "plan"> | null;
  findings: readonly TrackedFinding[];
  history: TriageHistory;
  rescuePending: boolean;
  alreadySplit?: boolean;
}): TriageDecision {
  const { card, stop, history } = input;
  if (!stop)
    return {
      action: "defer",
      reason: "it was blocked without a stop boros recorded (by hand): the user and the ladder decide",
    };
  const bound = (why: string, options = BOUND_OPTIONS): TriageDecision =>
    history.escalated
      ? { action: "defer", reason: `${why}; the human was already told, the ladder is the fallback` }
      : { action: "escalate", reason: why, brief: options };
  // An irreversible step is never acted on, and the human hears of it once per cause, whatever they were told of
  // before (an escalation for the bound says nothing of it). Later stops for it are held: no retry runs on them.
  const step = irreversibleStep(stop.reason, stop.cause);
  if (step) {
    const why = `its stop needs an irreversible step (${step}), which boros never takes by itself`;
    return history.escalatedIrreversible
      ? { action: "hold", reason: `${why}; the human was already told, so its automatic retry is dropped` }
      : { action: "escalate", reason: why, brief: IRREVERSIBLE_OPTIONS };
  }
  // A card that cannot be split had its one final clean round (ADR 0117): its digest entry holds the reason, and
  // neither a retry nor a split runs on it.
  if (finalRoundEnded(stop))
    return {
      action: "defer",
      reason:
        "it cannot be split and had its final clean round (ADR 0117): its digest entry holds the reason",
    };
  if (scopeTooWide(stop)) {
    if (history.split || input.alreadySplit)
      return bound(`it stopped as too wide for one run again, after it was already split`);
    return {
      action: "split",
      reason: `\`${stop.cause}\` shows its scope is too wide for one run: split into smaller cards instead of retried`,
      brief: splitBrief(card, stop),
    };
  }
  if (stop.plan === "retry")
    return { action: "defer", reason: `its stop has an automatic retry for \`${stop.cause}\` (ADR 0040)` };
  if (stop.cause === "review_exhausted" && input.rescuePending)
    return { action: "defer", reason: "its one rescue round is still to come (ADR 0053)" };
  if (!RETRIED_CAUSES.has(stop.cause))
    return {
      action: "defer",
      reason: `\`${stop.cause}\` is not one triage retries yet: its digest entry and the ladder (ADR 0069) handle it`,
    };
  if (history.retriesOfCause >= TRIAGE_RETRIES_PER_CAUSE)
    return bound(
      `it blocked again for \`${stop.cause}\` after ${history.retriesOfCause} triage retries for that cause, the bound`,
    );
  if (history.retriesOfCard >= TRIAGE_RETRIES_PER_CARD)
    return bound(`it blocked again after ${history.retriesOfCard} triage retries, the bound per card`);
  const open = input.findings.filter((f) => f.state === "open" || f.state === "disputed").length;
  return {
    action: "retry",
    reason:
      open > 0
        ? `\`${stop.cause}\` with ${open} open review ${open === 1 ? "finding" : "findings"}: retried on its branch with them quoted`
        : `\`${stop.cause}\` past its automatic retries: retried on its branch with its stop reason`,
    brief: retryBrief(card, stop, input.findings),
  };
}

/** What the human is told when triage escalates: the cause, the attempts and the options. */
export function escalationText(
  card: string,
  cause: string,
  attempts: number,
  reason: string,
  options: string = BOUND_OPTIONS,
): string {
  return [
    `${card} is blocked for \`${cause}\` and boros triage will not act on it by itself: ${reason}.`,
    `Attempts: ${attempts} triage ${attempts === 1 ? "retry" : "retries"} for this cause.`,
    options,
  ].join("\n");
}

// ---------- the store ----------

/** One blocked occurrence as stored. */
export interface TriageRow {
  seq: number;
  project: string;
  card: string;
  cause: string | null;
  /** The card_stops row of the stop that blocked it, when boros recorded one. */
  stopId: number | null;
  action: TriageAction;
  reason: string;
  brief: string | null;
  /** How far its action got: decided, then the action's steps, then done. */
  step: "decided" | "acting" | "done";
  outcome: string | null;
}

interface Row {
  event_seq: number;
  project: string;
  card_id: string;
  cause: string | null;
  stop_id: number | null;
  action: string;
  reason: string;
  brief: string | null;
  step: string;
  outcome: string | null;
}

const toRow = (r: Row): TriageRow => ({
  seq: r.event_seq,
  project: r.project,
  card: r.card_id,
  cause: r.cause,
  stopId: r.stop_id,
  action: r.action as TriageAction,
  reason: r.reason,
  brief: r.brief,
  step: r.step as TriageRow["step"],
  outcome: r.outcome,
});

/** The rows of a card, oldest first. */
export function triageRows(heart: Heart, project: string, card: string): TriageRow[] {
  return heart.d.db
    .all<Row>(
      "SELECT * FROM blocked_triage WHERE project = ? AND card_id = ? ORDER BY event_seq",
      project,
      card,
    )
    .map(toRow);
}

function rowOf(heart: Heart, seq: number): TriageRow | null {
  const r = heart.d.db.get<Row>("SELECT * FROM blocked_triage WHERE event_seq = ?", seq);
  return r ? toRow(r) : null;
}

function setStep(heart: Heart, seq: number, step: TriageRow["step"], outcome?: string): void {
  heart.d.db.run(
    "UPDATE blocked_triage SET step = ?, outcome = COALESCE(?, outcome), done_at = ? WHERE event_seq = ?",
    step,
    outcome ?? null,
    step === "done" ? heart.now().toISOString() : null,
    seq,
  );
}

export function history(heart: Heart, project: string, card: string, cause: string): TriageHistory {
  const rows = triageRows(heart, project, card);
  const acted = (r: TriageRow) => r.outcome === null || !r.outcome.startsWith("skipped");
  const failedSplit = (r: TriageRow) => r.action === "split" && r.outcome === "escalated: the split failed";
  const retries = rows.filter((r) => r.action === "retry" && acted(r));
  return {
    retriesOfCause: retries.filter((r) => r.cause === cause).length,
    retriesOfCard: retries.length,
    // A skipped row (its stop superseded before triage acted) told nobody; a split that failed and escalated did.
    escalated: rows.some((r) => r.cause === cause && acted(r) && (r.action === "escalate" || failedSplit(r))),
    escalatedIrreversible: rows.some(
      (r) => r.action === "escalate" && r.cause === cause && acted(r) && r.brief === IRREVERSIBLE_OPTIONS,
    ),
    split: rows.some((r) => r.action === "split" && (r.outcome === "split" || failedSplit(r))),
  };
}

// ---------- the consumer ----------

/**
 * The stop that blocked the card in this event: its last stop recorded at or before the event, not resumed before it
 * (a stop whose retry already ran is history, and a card blocked by hand later is not that stop's).
 */
function stopOf(heart: Heart, project: string, card: string, event: LoggedEvent): CardStop | null {
  const last = heart.recovery.stops
    .list(project, card)
    .filter((s) => !s.backfilled && s.stoppedAt <= event.at)
    .at(-1);
  if (!last) return null;
  return last.resumedAt === null || last.resumedAt >= event.at ? last : null;
}

/** Whether the reconciler is done with the event; waits a while for it, since the consumers run on their own. */
async function reconcilerDone(heart: Heart, seq: number): Promise<boolean> {
  if (!heart.eventConsumers.has(CRITERIA_CONSUMER)) return true;
  const deadline = Date.now() + RECONCILER_WAIT_MS;
  while (heart.eventConsumers.cursor(CRITERIA_CONSUMER) < seq) {
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, RECONCILER_POLL_MS).unref());
  }
  return true;
}

/**
 * Triage one `card.status_changed` event. Exactly one row, and so at most one action, per blocked occurrence: the row
 * is written before acting, each step of the action is marked as it is taken, and a replay or a restart finishes the
 * row's action from its step instead of deciding again.
 */
export async function triageBlocked(heart: Heart, event: LoggedEvent): Promise<void> {
  if (event.kind !== "card.status_changed" || event.data.to !== "blocked" || event.card === null) return;
  if (event.data.from === "blocked") return;
  const db = heart.d.db;
  const since = db.kvGet(SINCE);
  if (since && event.at < since) return;
  const project = heart.projects.list().find((p) => p.slug === event.project);
  if (!project) return;

  let row = rowOf(heart, event.seq);
  if (row?.step === "done") return;
  if (!row) {
    const card = heart.cachedCard(project.slug, event.card) ?? null;
    if (!card) return;
    const stop = stopOf(heart, project.slug, card.id, event);
    // The reconciler goes first: triage decides only once the reconciler's cursor passed the event, and an occurrence
    // it corrected (its correction kept for that event) is its own, so triage records nothing for it. Otherwise the
    // reconciler escalated or declined it, and triage acts.
    if (!(await reconcilerDone(heart, event.seq)))
      throw new Error(`the criteria reconciler is not done with event ${event.seq} yet`);
    if (db.kvGet(`${RECONCILED}${event.seq}`)) return;
    const record = heart.recovery.get(project.slug, card.id);
    const findings = stop?.cause === "review_exhausted" ? openFindings(heart, project.slug, card.id) : [];
    const decision = classify({
      card,
      stop,
      findings,
      history: history(heart, project.slug, card.id, stop?.cause ?? ""),
      rescuePending:
        stop?.cause === "review_exhausted" &&
        (record?.attempts.review_exhausted ?? 0) === 0 &&
        !heart.recovery.rescueUsed(project.slug, card.id),
      alreadySplit: readSplit(db, project.slug, card.id) !== null,
    });
    db.run(
      `INSERT OR IGNORE INTO blocked_triage (event_seq, project, card_id, cause, stop_id, action, reason, brief, step, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'decided', ?)`,
      event.seq,
      project.slug,
      card.id,
      stop?.cause ?? null,
      stop?.id ?? null,
      decision.action,
      decision.reason,
      decision.brief ?? null,
      heart.now().toISOString(),
    );
    row = rowOf(heart, event.seq);
    if (!row) return;
  }
  await act(heart, project, row);
}

/** The open findings of the card's pull request, from the review ledger. */
function openFindings(heart: Heart, project: string, card: string): TrackedFinding[] {
  const raw = heart.d.db.kvGet(`pr:${project}/${card}`);
  if (!raw) return [];
  let pr: number;
  try {
    const saved = SavedPullRequest.safeParse(JSON.parse(raw));
    if (!saved.success) return [];
    pr = saved.data.number;
  } catch (e) {
    // Not JSON: the runner writes it, so this never happens; the retry then quotes the stop reason alone.
    heart.d.log?.warn(`the saved pull request of ${project}/${card} is unreadable: ${String(e)}`);
    return [];
  }
  return new ReviewLedger(heart.d.db)
    .list({ project, card, pr })
    .filter((f) => f.state === "open" || f.state === "disputed");
}

/** Carry out a row's action from its step, then mark it done. A step that fails throws: the event comes again. */
async function act(heart: Heart, project: Project, row: TriageRow): Promise<void> {
  if (row.action === "hold") {
    hold(heart, project.slug, row);
    return;
  }
  if (row.action === "defer") {
    setStep(heart, row.seq, "done", "deferred");
    return;
  }
  const card = (await heart.cards(project)).find((c) => c.id === row.card);
  if (!card || card.status === "done" || card.status === "cancelled") {
    setStep(heart, row.seq, "done", "skipped: the card is gone or finished");
    return;
  }
  // Moved to the long-term backlog since it blocked: only the user brings it back (ADR 0109).
  if (isLongTerm(card)) {
    setStep(heart, row.seq, "done", "skipped: the card is in the long-term backlog");
    return;
  }
  if (row.action === "escalate") return escalate(heart, project, card, row);
  if (row.action === "split") return split(heart, project, card, row);
  return retry(heart, project, card, row);
}

function audit(heart: Heart, project: string, row: TriageRow, title: string, detail: string): void {
  heart.digest.recordNote(project, { ref: `${TRIAGE_CONSUMER}:${row.card}:${row.seq}`, title, detail });
}

/**
 * Schedule the retry on the card's branch, never from scratch: its work and its pull request stay. It goes through the
 * card's automatic retry (ADR 0040): its due time is the triage backoff and its stop reason the triage instruction, so
 * the tick's due retries (`startDueRetries`) bring it back to Ready with that instruction in its retry brief, after the
 * same checks as any automatic retry (a run of the card, a red main, a CI incident). One transaction: a restart either
 * finds it scheduled, audited and the row done, or none of them.
 */
async function retry(heart: Heart, project: Project, card: Card, row: TriageRow): Promise<void> {
  const db = heart.d.db;
  // This row counts among the card's retries already: its first retry waits the shortest backoff.
  const n = history(heart, project.slug, card.id, row.cause ?? "").retriesOfCard - 1;
  const dueAt = new Date(heart.now().getTime() + triageBackoffMs(n)).toISOString();
  const scheduled = db.tx(() => {
    const record = heart.recovery.get(project.slug, card.id);
    const last = heart.recovery.stops.list(project.slug, card.id).at(-1);
    // The occurrence's stop must still be the card's last one with nothing pending: a newer stop, a retry of the user
    // (which drops the recovery) or a retry already due owns the card now, and triage retries nothing a second time.
    if (!record || record.dueAt !== null || record.cause !== row.cause || last?.id !== row.stopId) {
      setStep(heart, row.seq, "done", "skipped: the card's stop was superseded before triage acted");
      return false;
    }
    db.run(
      "UPDATE card_recovery SET due_at = ?, reason = ? WHERE project = ? AND card_id = ?",
      dueAt,
      // The stop reason first, as the digest and the run summaries quote it, then the instruction the retry carries.
      // The note (why ADR 0040 planned no retry) stays: triage's own record is its row and the digest entry.
      `${record.reason}\n\n${row.brief ?? row.reason}`,
      project.slug,
      card.id,
    );
    // The digest entry commits with the scheduling and the row: a restart finds all three or none.
    audit(
      heart,
      project.slug,
      row,
      `${card.id}: triage retries it on its branch at ${dueAt}`,
      `${row.reason}. Instruction: ${row.brief ?? row.reason}`,
    );
    setStep(heart, row.seq, "done", "scheduled");
    return true;
  });
  if (!scheduled) return;
  quietNote(
    heart,
    project.slug,
    `${card.id} was blocked: boros triage retries it on its branch at ${dueAt} (${row.reason}).`,
  );
}

/**
 * Hold a stop that needs an irreversible step the human was already told of: its pending automatic retry (ADR 0040)
 * is dropped while the stop is still the card's last, and nothing else is done. Synchronous: one transaction.
 */
function hold(heart: Heart, project: string, row: TriageRow): void {
  heart.d.db.tx(() => {
    const record = heart.recovery.get(project, row.card);
    const last = heart.recovery.stops.list(project, row.card).at(-1);
    if (record?.dueAt && last?.id === row.stopId)
      heart.recovery.clearPending(project, row.card, `boros triage holds it: ${row.reason}`);
    setStep(heart, row.seq, "done", "held");
  });
}

/** A card's status in words, with its backlog lane. */
function statusText(card: Card): string {
  return isLongTerm(card) ? "in the long-term backlog" : card.status;
}

/** Whether the occurrence's own stop still owns the card: Blocked, and no newer stop recorded since. */
function current(heart: Heart, project: string, card: Card, row: TriageRow): boolean {
  const last = heart.recovery.stops.list(project, card.id).at(-1);
  return card.status === "blocked" && last?.id === row.stopId;
}

/**
 * Tell the human once: the card stays blocked, and the ladder is the fallback. A pending automatic retry of the stop
 * (ADR 0040) is dropped first, so nothing acts on a stop that needs an irreversible step.
 */
async function escalate(heart: Heart, project: Project, card: Card, row: TriageRow): Promise<void> {
  const cause = row.cause ?? "unrecorded";
  const attempts = triageRows(heart, project.slug, card.id).filter(
    (r) => r.action === "retry" && r.cause === row.cause && r.outcome === "scheduled",
  ).length;
  const text = escalationText(card.id, cause, attempts, row.reason, row.brief ?? BOUND_OPTIONS);
  if (row.step === "decided") {
    // Only the occurrence's own stop is escalated: a card that left Blocked or stopped again since belongs to what
    // came after (the user's retry, a newer stop and its own triage).
    if (!current(heart, project.slug, card, row)) {
      setStep(heart, row.seq, "done", "skipped: the card's stop was superseded before triage acted");
      return;
    }
    if (heart.recovery.get(project.slug, card.id)?.dueAt)
      heart.recovery.clearPending(project.slug, card.id, `boros triage escalated it: ${row.reason}`);
    // The row stays `decided` until the human was told: a restart during the post posts it again (at least once)
    // instead of skipping both the comment and the notification.
    await tell(heart, project, card, row, text, "decided");
    setStep(heart, row.seq, "acting");
  }
  heart.d.db.tx(() => {
    audit(heart, project.slug, row, `${card.id}: triage escalated it`, text);
    setStep(heart, row.seq, "done", "escalated");
  });
  heart.noteForHead(project.slug, text);
}

/** The one comment and notification of an escalation; a failure puts the row back to `back` and throws. */
async function tell(
  heart: Heart,
  project: Project,
  card: Card,
  row: TriageRow,
  text: string,
  back: TriageRow["step"],
): Promise<void> {
  try {
    await heart.backend.comment(project, card, `### boros needs one decision\n\n${text}`);
  } catch (e) {
    setStep(heart, row.seq, back);
    throw e;
  }
  // The phone gets the cause in a sentence; the options, ids and settings stay in the card's comment and detail.
  const ask = notice(
    headline(card.title, "needs you"),
    plainReason(row.reason, "boros could not unblock it by itself."),
    "Open the card to decide what comes next.",
  );
  heart.notify("card.needs_decision", ask.title, ask.body, `/p/${project.slug}/board`);
}

/**
 * Split a card too wide for one run with the replan routine (HEART-114: update_card on the card, create_cards for the
 * other pieces, chained by dependsOn), instead of retrying it. Its first piece keeps the card's id, branch and pull
 * request, and goes back to Ready with the split's instruction; the files its siblings now own are listed in its
 * brief (FIX-222). A split that cannot be made escalates instead. A restart mid-split finds the split saved and only
 * finishes sending the first piece back.
 */
async function split(heart: Heart, project: Project, card: Card, row: TriageRow): Promise<void> {
  const db = heart.d.db;
  if (row.step === "decided") {
    if (!current(heart, project.slug, card, row)) {
      setStep(heart, row.seq, "done", "skipped: the card's stop was superseded before triage acted");
      return;
    }
    // ADR 0040's pending retry would run the same width again: the split replaces it.
    if (heart.recovery.get(project.slug, card.id)?.dueAt)
      heart.recovery.clearPending(project.slug, card.id, `boros triage splits it: ${row.reason}`);
    setStep(heart, row.seq, "acting");
  }
  let pieces: string[];
  const saved = readSplit(db, project.slug, card.id);
  if (saved) {
    pieces = [card.id, ...saved.siblings.map((p) => p.id).filter((p) => p !== card.id)];
  } else {
    const r = await heart.replan(project, card, row.reason);
    // One piece is no error (ADR 0117): the card cannot be split, so it goes back for its one final clean round.
    if (!r.ok && r.unsplittable) return finalRound(heart, project, card, row, r.reason);
    if (!r.ok) {
      const text = escalationText(
        card.id,
        row.cause ?? "unrecorded",
        0,
        `${row.reason}, but the split could not be made (${r.reason})`,
      );
      await tell(heart, project, card, row, text, "acting");
      db.tx(() => {
        audit(heart, project.slug, row, `${card.id}: triage could not split it and escalated it`, text);
        setStep(heart, row.seq, "done", "escalated: the split failed");
      });
      heart.noteForHead(project.slug, text);
      return;
    }
    pieces = r.pieces.map((p) => p.id);
  }
  const head = (await heart.cards(project)).find((c) => c.id === card.id);
  // Where the first piece is, when the user moved it while its retry was prepared; null when it went back to Ready.
  let moved: string | null = null;
  if (head && head.status === "blocked") {
    await heart.runner.prepareRetry(project, head, row.brief ?? row.reason, "branch");
    // The preparation is slow: a card the user parked or moved meanwhile stays where they put it (ADR 0109).
    const now = heart.cachedCard(project.slug, head.id);
    if (now?.status === "blocked") await heart.setCardStatus(project, now, "ready");
    else moved = now ? statusText(now) : "gone";
  }
  db.tx(() => {
    audit(
      heart,
      project.slug,
      row,
      `${card.id}: triage split it into ${pieces.join(", ")}`,
      `${row.reason}. Its first piece keeps ${card.id}'s branch and pull request and ${moved ? `was left ${moved}, where it was moved meanwhile` : "is back in Ready"}.`,
    );
    setStep(heart, row.seq, "done", moved ? `split: the card was left ${moved}` : "split");
  });
  // No event narrates a split, and its first piece may stay where it was moved: it stays a chat message (boros#1600).
  heart.noteForHead(
    project.slug,
    `${card.id} was blocked as too wide for one run: boros triage split it into ${pieces.join(", ")} (${row.reason}).`,
  );
}

/**
 * A card whose replan gave one piece cannot be split (ADR 0117): its final clean round is recorded as due and it goes
 * back to Ready on its branch, where its next review that asks for changes is fixed once by the strongest AI; if that
 * round's review still asks for changes, the card goes to the digest. Audited, never told to the user as an error.
 */
async function finalRound(
  heart: Heart,
  project: Project,
  card: Card,
  row: TriageRow,
  why: string,
): Promise<void> {
  setFinalRound(heart.d.db, project.slug, card.id, "due");
  const head = (await heart.cards(project)).find((c) => c.id === card.id);
  let moved: string | null = null;
  if (head && head.status === "blocked") {
    await heart.runner.prepareRetry(
      project,
      head,
      `boros triage: ${card.id} stopped for \`${row.cause ?? "unrecorded"}\`, and ${why}, so it cannot be split. Its branch and pull request stay; its next review that asks for changes is fixed once by a stronger AI, the final clean round.`,
      "branch",
    );
    const now = heart.cachedCard(project.slug, head.id);
    if (now?.status === "blocked") await heart.setCardStatus(project, now, "ready");
    else moved = now ? statusText(now) : "gone";
  }
  heart.d.db.tx(() => {
    audit(
      heart,
      project.slug,
      row,
      `${card.id}: triage found it cannot be split and gave it a final round`,
      `${row.reason}, but ${why}. It ${moved ? `was left ${moved}, where it was moved meanwhile` : "is back in Ready for its final clean round"}.`,
    );
    setStep(heart, row.seq, "done", moved ? `final round: the card was left ${moved}` : "final round");
  });
}

/** The heart module of triage: no methods, only its own wiring (a consumer of the event log, ADR 0072). */
export class HeartBlockedTriage {}

declare module "./registry" {
  interface HeartMethods extends HeartBlockedTriage {}
}

registerHeartModule(HeartBlockedTriage, {
  init: (heart) => {
    if (heart.d.db.kvGet(SINCE) === null) heart.d.db.kvSet(SINCE, heart.now().toISOString());
    heart.eventConsumers.register(TRIAGE_CONSUMER, (event) => triageBlocked(heart, event));
  },
});
