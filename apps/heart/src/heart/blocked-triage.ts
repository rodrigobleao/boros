import type { Card, LoggedEvent, Project } from "@boros/shared";
import type { Heart } from "../heart";
import type { CardStop } from "../pipeline/card-stops";
import { REMEDY } from "../pipeline/recovery";
import { splitKey } from "../pipeline/replan";
import { ReviewLedger, sentText, type TrackedFinding } from "../pipeline/review";
import { SavedPullRequest } from "../pipeline/runner/support";
import { protectedPatterns } from "../pipeline/scope-widening";
import { CRITERIA_CONSUMER, reconcile } from "./criteria-reconcile";
import { registerHeartModule } from "./registry";

/**
 * The head's triage of blocked cards (boros#1278): a consumer of `card.status_changed` events (ADR 0072). Each newly
 * blocked card is classified by the stop that blocked it, read from the event itself (never from the card's current
 * status or its pending retry, which a due retry may have changed before this consumer runs), and gets one action:
 *
 * - **retry** on its branch with an instruction built from the stop (the open review findings, quoted), for a cause
 *   in `RETRIED_CAUSES`, bounded per card and per cause, and scheduled after a backoff through the card's automatic
 *   retry (ADR 0040);
 * - **replan** with the replan routine (update_card and create_cards) when the stop shows its scope is too wide;
 * - **escalate** once to the human, naming the cause, the attempts and the options: for a one-way door (deleting
 *   data, credentials, publishing) and when the bound is reached; the autopilot's ladder (ADR 0069) stays the
 *   fallback after it;
 * - **defer**: the stop already has an automatic retry (ADR 0040), its rescue round is pending (ADR 0053), its
 *   remedy is the ladder's (a fresh budget, a broken release), its cause is not one triage retries, or it was blocked
 *   by hand.
 *
 * A blocked event the criteria reconciler (#1277) resolved is the reconciler's: triage records nothing for it, and
 * decides only after the reconciler is done with the event, escalated or declined. Every action keeps the card's
 * branch and pull request; each is audited in the digest with its reason.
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
/** Splits triage makes of one card: a piece that is still too wide goes to the human. */
export const TRIAGE_REPLANS_PER_CARD = 1;

/** How long triage waits for the reconciler to be done with an event before it tries the event again. */
const RECONCILER_WAIT_MS = 30_000;
const RECONCILER_POLL_MS = 25;

/**
 * The kv prefix under which the criteria reconciler keeps the correction it applied for an event (criteria-reconcile.ts
 * PENDING): kept for good, so it says whether the reconciler acted on that event.
 */
const RECONCILED = "criteria-reconcile.pending.";
/** When triage first ran on this database: older blocked events are the ladder's, never replayed into actions. */
const SINCE = "blocked-triage.since";

export const TRIAGE_ACTIONS = ["retry", "replan", "escalate", "defer"] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

/** What triage decided for one blocked occurrence. */
export interface TriageDecision {
  action: TriageAction;
  /** Why, in words: the digest and the issue show it. */
  reason: string;
  /** The instruction of a retry. */
  brief?: string;
}

/** Causes whose remedy is the ladder's, not a retry: a fresh budget needs the user, a broken release its own path. */
const LADDER_CAUSES = new Set(["budget_exhausted", "broke_self_update", "quota_loop"]);

/**
 * Causes triage retries on the card's branch: a review that ended with findings still open (boros#1243), whose fix is
 * on record. Other causes keep ADR 0040's plan and the ladder until triage learns them.
 */
export const RETRIED_CAUSES: ReadonlySet<string> = new Set(["review_exhausted"]);

/**
 * One-way doors in a stop reason: deleting data, credentials, publishing, payments, rewriting shared history. Triage
 * never acts on them.
 */
const IRREVERSIBLE =
  /\b(credentials?|secrets?|api[ _-]?keys?|access[ _-]tokens?|passwords?|publish(?:es|ed|ing)?|deploy(?:s|ing)? to production|drop(?:s|ping)? (?:the )?(?:table|database|data)|delet(?:e|es|ing) (?:the |all |user |production )*(?:data|database|records|accounts?|users?|repositor(?:y|ies)|branch(?:es)?)|payments?|force[- ]push(?:es|ing)?)\b/i;

/** Whether a stop reason asks for an irreversible step. */
export function irreversible(reason: string): string | null {
  return reason.match(IRREVERSIBLE)?.[0] ?? null;
}

/** A stop whose reason shows the card's scope is too wide for scheduler.scopeCap, or the card too big for one run. */
export function tooWide(stop: Pick<CardStop, "cause" | "reason">): boolean {
  return (
    stop.cause === "attempt_cap" ||
    /scheduler\.scopeCap|scope (?:is )?too (?:wide|big|large)|too (?:big|wide|large) for one (?:attempt|run|card)/i.test(
      stop.reason,
    )
  );
}

/** What triage knows of a card's earlier triage, per cause. */
export interface TriageHistory {
  retriesOfCause: number;
  retriesOfCard: number;
  replans: number;
  /** Whether the card was already escalated to the human for this cause. */
  escalated: boolean;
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

/**
 * Decide what to do with one blocked occurrence, from the stop that blocked it. Pure.
 *
 * `stop` is null for a card blocked without a stop boros recorded (by hand); `rescuePending` says that its
 * review_exhausted stop still waits for its one rescue round.
 */
export function classify(input: {
  card: Pick<Card, "id" | "acceptance">;
  stop: Pick<CardStop, "cause" | "reason" | "plan"> | null;
  findings: readonly TrackedFinding[];
  history: TriageHistory;
  rescuePending: boolean;
}): TriageDecision {
  const { card, stop, history } = input;
  if (!stop)
    return {
      action: "defer",
      reason: "it was blocked without a stop boros recorded (by hand): the user and the ladder decide",
    };
  const oneWay = irreversible(stop.reason);
  if (oneWay)
    return {
      action: "escalate",
      reason: `its stop needs an irreversible step ("${oneWay}"): boros never takes one by itself`,
    };
  if (stop.plan === "retry")
    return { action: "defer", reason: `its stop has an automatic retry for \`${stop.cause}\` (ADR 0040)` };
  if (stop.cause === "review_exhausted" && input.rescuePending)
    return { action: "defer", reason: "its one rescue round is still to come (ADR 0053)" };
  if (LADDER_CAUSES.has(stop.cause))
    return { action: "defer", reason: `\`${stop.cause}\` is the escalation ladder's (ADR 0069)` };
  const bound = (why: string): TriageDecision =>
    history.escalated
      ? { action: "defer", reason: `${why}; the human was already told, the ladder is the fallback` }
      : { action: "escalate", reason: why };
  if (tooWide(stop)) {
    if (history.replans >= TRIAGE_REPLANS_PER_CARD)
      return bound(`it is still too wide after ${history.replans} split by triage`);
    return {
      action: "replan",
      reason: `its stop shows its scope is too wide for one run (\`${stop.cause}\`)`,
    };
  }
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
export function escalationText(card: string, cause: string, attempts: number, reason: string): string {
  return [
    `${card} is blocked for \`${cause}\` and boros triage will not act on it by itself: ${reason}.`,
    `Attempts: ${attempts} triage ${attempts === 1 ? "retry" : "retries"} for this cause.`,
    "Options: retry the card on its branch, split it into smaller cards, or cancel it (its branch keeps the work).",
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
  step: "decided" | "acting" | "prepared" | "done";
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

function history(heart: Heart, project: string, card: string, cause: string): TriageHistory {
  const rows = triageRows(heart, project, card);
  const acted = (r: TriageRow) => r.outcome === null || !r.outcome.startsWith("skipped");
  const retries = rows.filter((r) => r.action === "retry" && acted(r));
  return {
    retriesOfCause: retries.filter((r) => r.cause === cause).length,
    retriesOfCard: retries.length,
    replans: rows.filter((r) => r.action === "replan" && acted(r)).length,
    escalated: rows.some((r) => r.action === "escalate" && r.cause === cause),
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

/**
 * Whether the criteria reconciler corrects this occurrence (criteria-reconcile.ts reconcileBlocked): a card that is not
 * spec-backed, whose stop has an automatic retry, and whose criteria name test paths its write scope lacks.
 */
function reconcilerActs(heart: Heart, project: Project, card: Card, stop: CardStop | null): boolean {
  if (stop?.plan !== "retry" || card.spec) return false;
  return reconcile(card, protectedPatterns(heart.d.settings.get(), project.slug)).kind === "extend";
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
    // The reconciler goes first: a blocked occurrence it resolves is its own, and triage records nothing. It corrects
    // the scope only of a card whose stop has an automatic retry, so whether it does is known without waiting for it.
    if (db.kvGet(`${RECONCILED}${event.seq}`) || reconcilerActs(heart, project, card, stop)) return;
    // Otherwise triage acts only once the reconciler escalated or declined the event.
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
  if (row.action === "defer") {
    setStep(heart, row.seq, "done", "deferred");
    return;
  }
  const card = (await heart.cards(project)).find((c) => c.id === row.card);
  if (!card || card.status === "done" || card.status === "cancelled") {
    setStep(heart, row.seq, "done", "skipped: the card is gone or finished");
    return;
  }
  if (row.action === "escalate") return escalate(heart, project, card, row);
  if (row.action === "replan") return replan(heart, project, card, row);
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
 * finds it scheduled and the row done, or neither.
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
    setStep(heart, row.seq, "done", "scheduled");
    return true;
  });
  if (!scheduled) return;
  audit(
    heart,
    project.slug,
    row,
    `${card.id}: triage retries it on its branch at ${dueAt}`,
    `${row.reason}. Instruction: ${row.brief ?? row.reason}`,
  );
  heart.noteForHead(
    project.slug,
    `${card.id} was blocked: boros triage retries it on its branch at ${dueAt} (${row.reason}).`,
  );
}

/**
 * The kv key under which a row keeps the card's split record as it was before its replan began (`NO_SPLIT` for none).
 * The record itself says nothing of this replan: a piece of any earlier split has one for good (replan.ts saveSplit).
 */
const splitBeforeKey = (seq: number): string => `blocked-triage.split-before.${seq}`;
const NO_SPLIT = "none";

/**
 * Whether the row's replan already saved its pieces: the heart was killed in it, after the replan routine wrote the
 * card's split record. Only a record that differs from the one kept before the replan began says so; a record of an
 * earlier split (the card is one of its pieces) is unchanged and the card is still to be split.
 */
function replanSaved(heart: Heart, project: string, card: string, row: TriageRow): boolean {
  if (row.step !== "acting") return false;
  const before = heart.d.db.kvGet(splitBeforeKey(row.seq));
  if (before === null) return false;
  return (heart.d.db.kvGet(splitKey(project, card)) ?? NO_SPLIT) !== before;
}

/** Split with the replan routine (update_card, create_cards); the first piece keeps the card's id and its branch. */
async function replan(heart: Heart, project: Project, card: Card, row: TriageRow): Promise<void> {
  const db = heart.d.db;
  if (row.step === "decided" || row.step === "acting") {
    if (!replanSaved(heart, project.slug, card.id, row)) {
      // The record as it is now and the step, together: a restart compares the record with this one.
      db.tx(() => {
        db.kvSet(splitBeforeKey(row.seq), db.kvGet(splitKey(project.slug, card.id)) ?? NO_SPLIT);
        setStep(heart, row.seq, "acting");
      });
      const r = await heart.replan(project, card, `boros triage (#1278): ${row.reason}`);
      if (!r.ok) {
        db.tx(() => {
          db.run("DELETE FROM kv WHERE key = ?", splitBeforeKey(row.seq));
          db.run(
            "UPDATE blocked_triage SET action = 'escalate', reason = ?, step = 'decided' WHERE event_seq = ?",
            `its split failed (${r.reason})`,
            row.seq,
          );
        });
        const next = rowOf(heart, row.seq);
        if (next) await escalate(heart, project, card, next);
        return;
      }
    }
    const head = (await heart.cards(project)).find((c) => c.id === card.id) ?? card;
    if (head.status === "blocked")
      await heart.runner.prepareRetry(
        project,
        head,
        `boros triage (#1278) split this card: ${row.reason}. It continues on its branch with its narrower scope.`,
        "branch",
      );
    db.tx(() => {
      db.run("DELETE FROM kv WHERE key = ?", splitBeforeKey(row.seq));
      setStep(heart, row.seq, "prepared");
    });
  }
  const head = (await heart.cards(project)).find((c) => c.id === card.id) ?? card;
  if (head.status === "blocked") await heart.setCardStatus(project, head, "ready");
  audit(heart, project.slug, row, `${card.id}: triage split it`, row.reason);
  heart.noteForHead(project.slug, `${card.id} was blocked: boros triage split it (${row.reason}).`);
  setStep(heart, row.seq, "done", "replanned");
}

/** Tell the human once: the card stays blocked, and the ladder is the fallback. */
async function escalate(heart: Heart, project: Project, card: Card, row: TriageRow): Promise<void> {
  const cause = row.cause ?? "unrecorded";
  const attempts = triageRows(heart, project.slug, card.id).filter(
    (r) => r.action === "retry" && r.cause === row.cause && r.outcome === "scheduled",
  ).length;
  const text = escalationText(card.id, cause, attempts, row.reason);
  if (row.step === "decided") {
    setStep(heart, row.seq, "acting");
    try {
      await heart.backend.comment(project, card, `### boros needs one decision\n\n${text}`);
    } catch (e) {
      setStep(heart, row.seq, "decided");
      throw e;
    }
    heart.notify("card.needs_decision", `${card.id} needs you`, text, `/p/${project.slug}/board`);
  }
  audit(heart, project.slug, row, `${card.id}: triage escalated it`, text);
  heart.noteForHead(project.slug, text);
  setStep(heart, row.seq, "done", "escalated");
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
