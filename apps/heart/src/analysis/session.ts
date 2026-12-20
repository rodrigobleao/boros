import { randomUUID } from "node:crypto";
import type { ChatMode, ReviewState, SessionInfo } from "@boros/shared";
import type { Heart } from "../heart";
import { replacing } from "../heart/actions";
import { HeadAction } from "../sessions/protocol";
import { sessionTokens } from "../usage-metrics/metrics";
import { analysisBrief, analysisTypes, REPORT_RETRIES, readReport, reportRefusal } from "./analysis";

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

/**
 * Apply the proposals of the findings at these positions of a chat's report, each as its own audited command (the
 * batch path of head actions, so the undo log and the digest list every one). A finding is applied only when all
 * its proposals ran; `asked` says whether the user asked (their tap), which eat, bask and resume need.
 */
export async function applyFindings(
  h: Heart,
  sessionId: string,
  findings: number[],
  asked: boolean,
): Promise<{ review: ReviewState; failures: string[] }> {
  const mark = h.analyses.chat(sessionId);
  const review = h.analyses.review(sessionId);
  if (!mark || !review) throw new Error("this chat has no analysis report");
  const failures: string[] = [];
  for (const position of [...new Set(findings)]) {
    const finding = review.report.findings[position];
    if (!finding) throw new Error(`the report has no finding ${position}`);
    if (finding.proposals.length === 0) {
      failures.push(`finding ${position} has no proposal to apply`);
      continue;
    }
    let ok = true;
    for (const proposal of finding.proposals) {
      const action = HeadAction.safeParse(proposal);
      if (!action.success) {
        failures.push(`finding ${position}: a proposal is no valid action`);
        ok = false;
        continue;
      }
      const failed = await runProposal(h, mark.project, sessionId, action.data, asked);
      if (failed.length > 0) ok = false;
      failures.push(...failed.map((f) => `finding ${position}: ${f}`));
    }
    if (ok) h.analyses.mark(sessionId, "applied", [position]);
  }
  h.hub.publish({ type: "review.updated", sessionId, project: mark.project }, mark.project);
  return { review: h.analyses.review(sessionId) ?? review, failures };
}

/** Mark findings as not wanted: their proposals are never applied by this report. */
export function skipFindings(h: Heart, sessionId: string, findings: number[]): ReviewState {
  const mark = h.analyses.chat(sessionId);
  const review = h.analyses.mark(sessionId, "skipped", findings);
  if (!mark || !review) throw new Error("this chat has no analysis report");
  h.hub.publish({ type: "review.updated", sessionId, project: mark.project }, mark.project);
  return review;
}

/** One proposal as its own persisted one-action batch; resolves to why it failed, nothing when it ran. */
async function runProposal(
  h: Heart,
  project: string,
  sessionId: string,
  action: HeadAction,
  asked: boolean,
): Promise<string[]> {
  const batch = h.openBatch(project, sessionId, [{ action }], false, asked);
  const done = replacing(h, action.action === "cancel_card" ? [`${project}/${action.card}`] : []);
  try {
    return (await h.runBatch(batch).finally(done)).failures;
  } finally {
    h.settleBatch(batch);
  }
}
