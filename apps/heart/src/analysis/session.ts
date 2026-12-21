import { randomUUID } from "node:crypto";
import {
  type ChatMode,
  type ProposalState,
  type ProposalStatus,
  proposalKey,
  type ReviewState,
  type SessionInfo,
  transition,
} from "@boros/shared";
import type { Heart } from "../heart";
import { replacing } from "../heart/actions";
import { HeadAction } from "../sessions/protocol";
import { sessionTokens } from "../usage-metrics/metrics";
import { analysisBrief, analysisTypes, REPORT_RETRIES, readReport, reportRefusal } from "./analysis";
import { applyMessagesOutcomes, MESSAGES_TYPE, settleOutcomes } from "./messages-outcomes";

/**
 * Analysis sessions (HEART-83): each runs as a chat of its own, on the planning role, read-only, and ends with a
 * boros-analysis report. The functions take the heart so `HeartHeads` stays a list of one-line methods.
 */

/**
 * Start the analysis of `type` in `projectSlug`: a new chat opens at once, and its session works in the background.
 * The chat follows `mode`: in an autonomous one the report's proposals apply as soon as it is accepted.
 */
export function startAnalysis(
  h: Heart,
  projectSlug: string,
  type: string,
  opts: { mode?: ChatMode } = {},
): SessionInfo {
  const project = h.projects.get(projectSlug);
  const known = analysisTypes(h.d.paths.brain);
  if (!known.includes(type))
    throw new Error(`there is no ${type} analysis: the types are ${known.join(", ") || "none"}`);
  const id = randomUUID();
  h.sessions.chats.register(id, projectSlug, "free", null);
  h.sessions.chats.setTitleSource(id, "user");
  h.analyses.begin(id, projectSlug, type);
  const spawned = h.spawnProjectHead(projectSlug, { id, title: `Analysis: ${type}` });
  const info = opts.mode ? h.sessions.setChatMode(id, opts.mode) : spawned;
  h.inBackground(
    h.headTurn(info, analysisBrief(type, project), "heart"),
    `the ${type} analysis of ${projectSlug}`,
  );
  return info;
}

/** The line that announces an accepted report in its chat; the UI shows the report on this message. */
export function reportReady(type: string, findings: number): string {
  return `The ${type} analysis is ready: ${findings} finding(s).`;
}

/** Whether a chat line is the announcement of a report of this type (`reportReady`). */
export function announcesReport(text: string, type: string): boolean {
  return text.startsWith(`The ${type} analysis is ready: `);
}

/**
 * The reply of an analysis chat's session: a valid report is kept (with what the analysis measurably cost), a refused
 * one, or none while the chat has no report yet, is asked for again, and any other reply is a follow-up answer. False
 * when the chat is no analysis, so the head's own output handling goes on.
 */
export async function handleAnalysisOutput(
  h: Heart,
  sessionId: string,
  text: string,
  round: number,
): Promise<boolean> {
  const mark = h.analyses.chat(sessionId);
  const info = h.sessions.get(sessionId);
  if (!mark || !info) return false;
  const reading = readReport(text, mark.type);
  if (reading.kind === "report") {
    // A messages report's requests join open cards read from the cache: read the board first, so that nothing awaits
    // between the acceptance and the outcomes' persisted batches (boros#795).
    if (mark.type === MESSAGES_TYPE)
      await h.cards(h.projects.get(mark.project)).catch((e: unknown) => {
        h.d.log?.warn(
          `the messages outcomes of ${mark.project} read a stale board: ${e instanceof Error ? e.message : e}`,
        );
      });
    const at = h.now().toISOString();
    const review = h.analyses.accept(sessionId, reading.report, at);
    h.analyses.recordCost({
      type: mark.type,
      project: mark.project,
      session: sessionId,
      costUsd: info.costUsd,
      tokens: sessionTokens(h.d.db, sessionId),
      at,
    });
    h.sessionMessage(mark.project, sessionId, reportReady(mark.type, review.report.findings.length));
    h.hub.publish({ type: "review.updated", sessionId, project: mark.project }, mark.project);
    // A messages report's outcomes (memory items, cards) run on acceptance in any mode, audited (boros#795); its
    // proposals keep the states of ADR 0111 below.
    if (mark.type === MESSAGES_TYPE) await applyMessagesOutcomes(h, sessionId, text);
    if (h.sessions.chatMode(sessionId) === "autonomous") {
      const all = review.report.findings.flatMap((f, i) => (f.proposals.length > 0 ? [i] : []));
      if (all.length > 0) await applyFindings(h, sessionId, all, false);
    }
    return true;
  }
  if (reading.kind === "none" && mark.reported) return true;
  const why = reading.kind === "refused" ? reading.why : "it has no boros-analysis block";
  if (h.analyses.refused(sessionId) > REPORT_RETRIES) {
    h.sessionMessage(
      mark.project,
      sessionId,
      `The ${mark.type} analysis gave no valid report after ${REPORT_RETRIES} more tries (${why}).`,
    );
    return true;
  }
  await h.headTurn(info, reportRefusal(why), "heart", { round: round + 1 });
  return true;
}

/** What happened to one proposal of a request: its state after it, or why nothing was done with it. */
export interface ProposalOutcome {
  finding: number;
  proposal: number;
  state: ProposalState;
  /** Set when the request did nothing with it (`refused`), or when it failed. */
  why?: string;
  refused?: boolean;
}

/** The state of one proposal of a review (ADR 0111): pending when nothing recorded it. */
export function proposalStatus(review: ReviewState, finding: number, proposal: number): ProposalStatus {
  const known = review.proposals?.[proposalKey(finding, proposal)];
  if (known) return known;
  // A review saved before proposals had states only lists the findings applied or skipped as a whole.
  if (review.applied.includes(finding)) return { state: "applied" };
  if (review.skipped.includes(finding)) return { state: "skipped" };
  return { state: "pending" };
}

/** Proposals this process is running now (an apply or a confirmed action): a `running` one not here was interrupted. */
const live = new Set<string>();
const liveKey = (sessionId: string, at: string, f: number, k: number): string =>
  `${sessionId}\u0000${at}\u0000${proposalKey(f, k)}`;

const INTERRUPTED = "interrupted: boros restarted while it ran";

interface ActionState {
  state: string;
  result: string | null;
  pending_id: string | null;
}

/** The persisted head action a proposal ran as: the one its confirmation queued, or the one of its batch. */
function actionRow(h: Heart, status: ProposalStatus): ActionState | undefined {
  if (status.pendingId)
    return h.d.db.get<ActionState>(
      "SELECT state, result, pending_id FROM head_actions WHERE pending_id = ? LIMIT 1",
      status.pendingId,
    );
  if (status.batch)
    return h.d.db.get<ActionState>(
      "SELECT state, result, pending_id FROM head_actions WHERE batch = ? ORDER BY position LIMIT 1",
      status.batch,
    );
  return undefined;
}

/**
 * Bring the proposals a restarted heart left `running` or `waiting_confirmation` back in step with what became of
 * their action (ADR 0111), so none stays in a state nothing can leave. The heart finishes or ends the persisted
 * action after its restart (`resumeBatch`); the proposal follows it here: applied when the action was done, failed
 * with the reason when it failed or its record is gone, waiting when it now waits for the user, and still running
 * only while the heart is finishing it. A confirmation whose queue is gone can no longer come: failed, so Apply
 * retries it. Read before a review is served, applied or skipped.
 */
export function recoverInterrupted(h: Heart, sessionId: string): void {
  // A messages report's card outcomes follow their head actions the same way (boros#795).
  settleOutcomes(h, sessionId);
  const review = h.analyses.review(sessionId);
  if (!review) return;
  for (const [key, status] of Object.entries(review.proposals ?? {})) {
    const [f, k] = key.split(".").map(Number);
    if (f === undefined || k === undefined) continue;
    const move = (to: ProposalState, extra: { reason?: string; pendingId?: string } = {}) =>
      moveProposal(h, sessionId, review.at, f, k, to, extra);
    if (status.state === "waiting_confirmation") {
      if (!status.pendingId || !h.pendingActions.has(status.pendingId))
        move("failed", { reason: "its confirmation was lost: boros restarted before you confirmed it" });
      continue;
    }
    if (status.state !== "running" || live.has(liveKey(sessionId, review.at, f, k))) continue;
    const row = actionRow(h, status);
    if (row?.state === "done") move("applied");
    else if (!row || row.state === "failed" || row.state === "not_run")
      move("failed", { reason: row?.result ?? INTERRUPTED });
    else if (row.state === "waiting" && row.pending_id && h.pendingActions.has(row.pending_id))
      move("waiting_confirmation", { pendingId: row.pending_id });
    // Otherwise the heart is finishing the action after its restart: the proposal follows it at the next read.
  }
}

/** `applied` and `skipped` of a review follow from its proposals; a finding with none is skipped by position. */
function settled(review: ReviewState): ReviewState {
  const applied: number[] = [];
  const skipped: number[] = [];
  review.report.findings.forEach((f, i) => {
    if (f.proposals.length === 0) {
      if (review.skipped.includes(i)) skipped.push(i);
      return;
    }
    const states = f.proposals.map((_, k) => proposalStatus(review, i, k).state);
    if (states.every((x) => x === "applied")) applied.push(i);
    else if (states.every((x) => x === "applied" || x === "skipped")) skipped.push(i);
  });
  return { ...review, applied, skipped };
}

function saveReview(h: Heart, sessionId: string, review: ReviewState): ReviewState {
  const next = settled(review);
  h.d.db.kvSet(`analysis.review.${sessionId}`, JSON.stringify(next));
  return next;
}

function publishReview(h: Heart, sessionId: string, project: string): void {
  h.hub.publish({ type: "review.updated", sessionId, project }, project);
}

/**
 * Move one proposal to `to` in the report `at`, by the transitions of ADR 0111. False when a newer report replaced
 * that one (nothing is written then); throws when the transition is not allowed.
 */
function moveProposal(
  h: Heart,
  sessionId: string,
  at: string,
  finding: number,
  proposal: number,
  to: ProposalState,
  extra: { reason?: string; pendingId?: string; batch?: string } = {},
): boolean {
  const review = h.analyses.review(sessionId);
  const mark = h.analyses.chat(sessionId);
  if (!review || !mark || review.at !== at) return false;
  const from = proposalStatus(review, finding, proposal).state;
  transition(from, to);
  const status: ProposalStatus = { state: to, ...extra };
  saveReview(h, sessionId, {
    ...review,
    proposals: { ...(review.proposals ?? {}), [proposalKey(finding, proposal)]: status },
  });
  publishReview(h, sessionId, mark.project);
  return true;
}

/**
 * Apply the proposals of the findings at these positions of a chat's report, each as its own audited command (the
 * batch path of head actions, so the undo log and the digest list every one). The autonomous path of a report
 * accepted in an autonomous chat, and the head's: `asked` says whether the user asked (their tap), which eat, bask
 * and resume need. A finding applied has all its proposals applied; one that waits for a confirmation is not.
 */
export async function applyFindings(
  h: Heart,
  sessionId: string,
  findings: number[],
  asked: boolean,
): Promise<{ review: ReviewState; failures: string[] }> {
  const review = h.analyses.review(sessionId);
  if (!h.analyses.chat(sessionId) || !review) throw new Error("this chat has no analysis report");
  const failures: string[] = [];
  const all = [...new Set(findings)];
  for (const position of all) {
    const finding = review.report.findings[position];
    if (!finding) throw new Error(`the report has no finding ${position}`);
    if (finding.proposals.length === 0) failures.push(`finding ${position} has no proposal to apply`);
  }
  const run = await applyProposals(h, sessionId, { findings: all, asked });
  for (const o of run.outcomes)
    if (o.state === "failed" && o.why) failures.push(`finding ${o.finding}: ${o.why}`);
  if (run.replaced) failures.push(run.replaced);
  return { review: run.review, failures };
}

/**
 * Apply proposals, one at a time: `proposal` narrows it to one proposal of the single finding named. A proposal that
 * is not `pending` or `failed` is refused and nothing runs for it; `at` is the report the caller saw, and a newer
 * one stops the run (`replaced`), also between two proposals.
 */
export async function applyProposals(
  h: Heart,
  sessionId: string,
  req: { findings: number[]; proposal?: number; at?: string; asked: boolean },
): Promise<{ review: ReviewState; outcomes: ProposalOutcome[]; replaced?: string }> {
  recoverInterrupted(h, sessionId);
  const mark = h.analyses.chat(sessionId);
  const first = h.analyses.review(sessionId);
  if (!mark || !first) throw new Error("this chat has no analysis report");
  const at = req.at ?? first.at;
  const unique = [...new Set(req.findings)];
  if (req.proposal !== undefined && unique.length !== 1)
    throw new Error("a single proposal is applied for one finding");
  const targets = unique.flatMap((f) => {
    const finding = first.report.findings[f];
    if (!finding) throw new Error(`the report has no finding ${f}`);
    if (req.proposal !== undefined && !finding.proposals[req.proposal])
      throw new Error(`finding ${f} has no proposal ${req.proposal}`);
    return finding.proposals.flatMap((_, k) =>
      req.proposal === undefined || req.proposal === k ? [[f, k]] : [],
    );
  });
  const outcomes: ProposalOutcome[] = [];
  const current = (): ReviewState | null => {
    const r = h.analyses.review(sessionId);
    return r && r.at === at ? r : null;
  };
  let replaced = false;
  for (const [f, k] of targets) {
    if (f === undefined || k === undefined) continue;
    // Read again before each proposal: a report replaced meanwhile is never acted on.
    const now = current();
    if (!now) {
      replaced = true;
      break;
    }
    const status = proposalStatus(now, f, k);
    if (status.state !== "pending" && status.state !== "failed") {
      const why =
        status.state === "running"
          ? "it is running now"
          : status.state === "waiting_confirmation"
            ? "it is waiting for your confirmation in the chat"
            : `it is already ${status.state}`;
      outcomes.push({ finding: f, proposal: k, state: status.state, refused: true, why });
      continue;
    }
    // Claimed before anything awaits: a second request sees it running and runs nothing. Its batch is recorded
    // with the claim, so a heart that restarts meanwhile finds what became of the action.
    const claim = liveKey(sessionId, at, f, k);
    live.add(claim);
    let result: ProposalRun;
    let moved: boolean;
    try {
      const action = HeadAction.safeParse(now.report.findings[f]?.proposals[k]);
      const batch = action.success
        ? h.openBatch(mark.project, sessionId, [{ action: action.data }], false, req.asked)
        : undefined;
      moveProposal(h, sessionId, at, f, k, "running", batch ? { batch } : {});
      try {
        result =
          action.success && batch
            ? await runProposal(h, mark.project, action.data, batch)
            : { kind: "failed", why: "the proposal is no valid action" };
      } catch (e) {
        result = { kind: "failed", why: e instanceof Error ? e.message : String(e) };
      }
      moved =
        result.kind === "done"
          ? moveProposal(h, sessionId, at, f, k, "applied")
          : result.kind === "waiting"
            ? moveProposal(h, sessionId, at, f, k, "waiting_confirmation", { pendingId: result.pendingId })
            : moveProposal(h, sessionId, at, f, k, "failed", { reason: result.why });
    } finally {
      live.delete(claim);
    }
    if (!moved) {
      replaced = true;
      break;
    }
    outcomes.push({
      finding: f,
      proposal: k,
      state:
        result.kind === "done" ? "applied" : result.kind === "waiting" ? "waiting_confirmation" : "failed",
      ...(result.kind === "failed" ? { why: result.why } : {}),
    });
  }
  publishReview(h, sessionId, mark.project);
  const review = h.analyses.review(sessionId) ?? first;
  const out = { review, outcomes };
  if (!replaced) return out;
  const ran = outcomes.filter((o) => !o.refused).length;
  return {
    ...out,
    replaced: `the report was replaced by a newer one: read it again (${ran} proposal(s) of the old one ran)`,
  };
}

/**
 * Skip the proposals of these findings that are `pending` or `failed`. One that runs or waits for a confirmation is
 * refused (its confirmation is still actionable), and one applied stays applied. A finding without proposals is
 * skipped by position.
 */
export function skipProposals(
  h: Heart,
  sessionId: string,
  req: { findings: number[]; proposal?: number; at?: string },
): { review: ReviewState; outcomes: ProposalOutcome[]; replaced?: string } {
  recoverInterrupted(h, sessionId);
  const mark = h.analyses.chat(sessionId);
  const held = h.analyses.review(sessionId);
  if (!mark || !held) throw new Error("this chat has no analysis report");
  if (req.at !== undefined && req.at !== held.at)
    return { review: held, outcomes: [], replaced: "the report was replaced by a newer one: read it again" };
  const outcomes: ProposalOutcome[] = [];
  const noProposal: number[] = [];
  const unique = [...new Set(req.findings)];
  if (req.proposal !== undefined && unique.length !== 1)
    throw new Error("a single proposal is skipped for one finding");
  for (const f of unique) {
    const finding = held.report.findings[f];
    if (!finding) throw new Error(`the report has no finding ${f}`);
    if (req.proposal !== undefined && !finding.proposals[req.proposal])
      throw new Error(`finding ${f} has no proposal ${req.proposal}`);
    if (finding.proposals.length === 0) noProposal.push(f);
    for (const k of finding.proposals.keys()) {
      if (req.proposal !== undefined && req.proposal !== k) continue;
      const status = proposalStatus(held, f, k);
      if (status.state === "pending" || status.state === "failed") {
        moveProposal(h, sessionId, held.at, f, k, "skipped");
        outcomes.push({ finding: f, proposal: k, state: "skipped" });
      } else {
        const why =
          status.state === "running"
            ? "it is running now"
            : status.state === "waiting_confirmation"
              ? "it is waiting for your confirmation in the chat"
              : `it is already ${status.state}`;
        outcomes.push({ finding: f, proposal: k, state: status.state, refused: true, why });
      }
    }
  }
  if (noProposal.length > 0) {
    const r = h.analyses.review(sessionId) ?? held;
    saveReview(h, sessionId, { ...r, skipped: [...new Set([...r.skipped, ...noProposal])] });
  }
  publishReview(h, sessionId, mark.project);
  return { review: h.analyses.review(sessionId) ?? held, outcomes };
}

/** Mark findings as not wanted: their pending proposals are never applied by this report. */
export function skipFindings(h: Heart, sessionId: string, findings: number[]): ReviewState {
  return skipProposals(h, sessionId, { findings }).review;
}

/** The proposal of a chat's report that waits on this queued action, if any. */
function waitingOn(
  h: Heart,
  sessionId: string,
  pendingId: string,
): { at: string; f: number; k: number } | null {
  const review = h.analyses.review(sessionId);
  if (!review) return null;
  for (const [key, status] of Object.entries(review.proposals ?? {})) {
    if (status.pendingId !== pendingId) continue;
    if (status.state !== "waiting_confirmation" && status.state !== "running") continue;
    const [f, k] = key.split(".").map(Number);
    if (f !== undefined && k !== undefined) return { at: review.at, f, k };
  }
  return null;
}

/**
 * The user confirmed a queued action in the chat (`started`), and it then `succeeded` or failed with a reason (or
 * was rejected): the proposal that waited on it follows, and the report is published again (ADR 0111).
 */
export function confirmationSettled(
  h: Heart,
  sessionId: string | null,
  pendingId: string,
  result: "started" | { ok: true } | { ok: false; why: string },
): void {
  if (!sessionId) return;
  const at = waitingOn(h, sessionId, pendingId);
  if (!at) return;
  if (result === "started") {
    live.add(liveKey(sessionId, at.at, at.f, at.k));
    moveProposal(h, sessionId, at.at, at.f, at.k, "running", { pendingId });
    return;
  }
  live.delete(liveKey(sessionId, at.at, at.f, at.k));
  // A rejection never started: it goes straight from waiting to failed.
  if (result.ok) moveProposal(h, sessionId, at.at, at.f, at.k, "applied");
  else moveProposal(h, sessionId, at.at, at.f, at.k, "failed", { reason: result.why });
}

type ProposalRun =
  | { kind: "done" }
  | { kind: "waiting"; pendingId: string }
  | { kind: "failed"; why: string };

/**
 * One proposal as its own persisted one-action batch, already opened. An action that waits for the user's tap or
 * Face ID is `waiting`; one that failed, or ended without running, is `failed` with why.
 */
async function runProposal(
  h: Heart,
  project: string,
  action: HeadAction,
  batch: string,
): Promise<ProposalRun> {
  const done = replacing(h, action.action === "cancel_card" ? [`${project}/${action.card}`] : []);
  try {
    const failures = (await h.runBatch(batch).finally(done)).failures;
    if (failures.length > 0) return { kind: "failed", why: failures.join("; ") };
    const row = actionRow(h, { state: "running", batch });
    if (row?.state === "done") return { kind: "done" };
    if (row?.state === "waiting" && row.pending_id) return { kind: "waiting", pendingId: row.pending_id };
    return {
      kind: "failed",
      why: `it did not run (${row?.state ?? "unknown"}${row?.result ? `: ${row.result}` : ""})`,
    };
  } finally {
    h.settleBatch(batch);
  }
}
