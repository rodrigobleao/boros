import { Decision } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { parseFangReport, parseVerdict } from "../sessions/protocol";
import { maskSecrets } from "../transcripts/mask";
import { sentText, type TrackedFinding } from "./review";

/**
 * A card's history as its rescue round reads it (#1281): the sections of the rescue brief, built from what the heart
 * recorded, and the `rescue_history` tool that pages through them and through what the brief leaves out. Everything
 * here only reads, is limited to one card of one project, and masks secrets.
 */

/** Reads of the heart's database only. */
export type HistoryDb = Pick<Db, "get" | "all" | "kvGet">;

/** Whose history: one card of one project. */
export interface HistoryScope {
  project: string;
  card: string;
}

/** The name of the tool a rescue session reads its card's history with. */
export const HISTORY_TOOL = "rescue_history";

/** What the rescue role may read of its card; nothing else of boros's state. */
export const HISTORY_SECTIONS = [
  "decisions",
  "attempts",
  "blocked",
  "ci",
  "reviews",
  "sessions",
  "messages",
  "events",
] as const;
export type HistorySection = (typeof HISTORY_SECTIONS)[number];

/** The sections the rescue brief holds, in the order it keeps them when it must cut. */
export const BRIEF_SECTIONS = ["decisions", "attempts", "blocked", "ci"] as const;
export type BriefSectionKey = (typeof BRIEF_SECTIONS)[number];

const TITLES: Record<BriefSectionKey, string> = {
  decisions: "Technical decisions and their rationale",
  attempts: "Earlier attempts",
  blocked: "Why the card was blocked before",
  ci: "CI evidence",
};

/** The tool call that returns a section from `cursor` on, as the brief writes it where it omits text. */
export function historyCall(section: HistorySection, cursor: number): string {
  return `${HISTORY_TOOL} ${JSON.stringify({ section, cursor: String(cursor) })}`;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const capped = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** The card's id and the ids it had before (ADR 0035): its older records keep those. */
function cardIds(db: HistoryDb, scope: HistoryScope): string[] {
  const aliases = db
    .all<{ alias: string }>(
      "SELECT alias FROM card_aliases WHERE project = ? AND id = ?",
      scope.project,
      scope.card,
    )
    .map((r) => r.alias);
  return [...new Set([scope.card, ...aliases])];
}

/** Those ids as the one JSON parameter the queries below match a card with. */
const idsOf = (db: HistoryDb, scope: HistoryScope): string => JSON.stringify(cardIds(db, scope));

const OF_CARD = "IN (SELECT value FROM json_each(?))";

interface SessionRow {
  id: string;
  kind: string;
  role: string;
  runtime: string;
  tier: string;
  state: string;
  started_at: string;
  ended_at: string | null;
}

function sessionsOf(db: HistoryDb, scope: HistoryScope): SessionRow[] {
  return db.all<SessionRow>(
    `SELECT id, kind, role, runtime, tier, state, started_at, ended_at FROM sessions
     WHERE project = ? AND card_id ${OF_CARD} ORDER BY started_at, rowid`,
    scope.project,
    idsOf(db, scope),
  );
}

interface MessageRow {
  role: string;
  text: string;
  at: string;
}

function messagesOf(db: HistoryDb, session: string): MessageRow[] {
  return db.all<MessageRow>(
    "SELECT role, text, at FROM messages WHERE session_id = ? ORDER BY at, rowid",
    session,
  );
}

const FindingRow = z.object({
  pr: z.number(),
  id: z.number(),
  state: z.enum(["open", "resolved", "disputed"]),
  file: z.string().nullable(),
  line: z.string().nullable(),
  summary: z.string(),
  rule: z.string().nullable(),
  evidence: z.string().nullable(),
  why: z.string().nullable(),
  opened_round: z.number(),
  updated_round: z.number(),
});

/** Every finding the reviews of the card's pull requests tracked, with the pull request it is on. */
export function trackedFindings(
  db: HistoryDb,
  scope: HistoryScope,
): Array<{ pr: number; finding: TrackedFinding }> {
  return db
    .all(
      `SELECT * FROM review_findings WHERE project = ? AND card ${OF_CARD} ORDER BY pr, id`,
      scope.project,
      idsOf(db, scope),
    )
    .flatMap((row) => {
      const read = FindingRow.safeParse(row);
      if (!read.success) return [];
      const r = read.data;
      const finding: TrackedFinding = {
        id: r.id,
        state: r.state,
        summary: r.summary,
        ...(r.file !== null ? { file: r.file } : {}),
        ...(r.line !== null ? { line: r.line } : {}),
        ...(r.rule !== null ? { rule: r.rule } : {}),
        ...(r.evidence !== null ? { evidence: r.evidence } : {}),
        ...(r.why !== null ? { why: r.why } : {}),
        openedRound: r.opened_round,
        updatedRound: r.updated_round,
      };
      return [{ pr: r.pr, finding }];
    });
}

/**
 * The findings no review has seen fixed (open or disputed), each with its evidence: a finding of an earlier run stays
 * here even when the reviews of this run did not repeat it.
 */
export function unresolvedFindings(db: HistoryDb, scope: HistoryScope): string[] {
  return trackedFindings(db, scope)
    .filter(({ finding }) => finding.state !== "resolved")
    .map(({ finding }) =>
      maskSecrets(
        finding.state === "disputed"
          ? `${sentText(finding)}\n   Disputed, and still to be decided: ${finding.why ?? "no reason was recorded."}`
          : sentText(finding),
      ),
    );
}

/** The decisions recorded for the card (the judge's, a research's, a fang's, the user's), each with its rationale. */
function decisionsText(db: HistoryDb, scope: HistoryScope): string {
  const rows = db.all<{ json: string }>(
    `SELECT json FROM decisions WHERE project = ? AND card_id ${OF_CARD} ORDER BY seq`,
    scope.project,
    idsOf(db, scope),
  );
  const lines: string[] = [];
  for (const row of rows) {
    let raw: unknown;
    try {
      raw = JSON.parse(row.json);
    } catch (e) {
      lines.push(`- A recorded decision could not be read: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const read = Decision.safeParse(raw);
    if (!read.success) {
      lines.push("- A recorded decision could not be read: it does not have a decision's shape.");
      continue;
    }
    const d = read.data;
    const state = d.supersededBy ? `swapped for ${d.supersededBy}` : d.status;
    lines.push(
      `- ${d.id} (by ${d.origin}, ${state}): ${oneLine(d.question)} → ${oneLine(d.choice)}\n  Why: ${oneLine(d.rationale) || "no rationale was recorded."}`,
    );
  }
  for (const { pr, finding } of trackedFindings(db, scope)) {
    if (finding.state !== "disputed") continue;
    lines.push(
      `- Review finding F${finding.id} of pull request #${pr} is disputed: ${oneLine(finding.summary)}\n  Why: ${oneLine(finding.why ?? "") || "no reason was recorded."}`,
    );
  }
  return lines.join("\n");
}

/** What a session's messages say failed in it: a runtime error, a lost session, a move to another AI. */
const FAILURE_NOTE = /^(error: |Stopped: |Session lost: |The runtime could not resume)|is unavailable \(/;

/**
 * The turns of a session that failed, with the reason the heart recorded. A message sent again with no answer in
 * between is a turn the runtime failed and the heart retried (a review turn, a fang's); a failure note that no retry
 * followed is a failure of its own.
 */
export function failedTurns(messages: MessageRow[]): string[] {
  const failed: string[] = [];
  let pending: { text: string; notes: string[] } | null = null;
  const flush = () => {
    for (const note of pending?.notes ?? []) failed.push(`a turn failed: ${note}`);
  };
  for (const m of messages) {
    if (m.role === "assistant" || m.role === "tool") {
      flush();
      pending = null;
      continue;
    }
    if (pending && m.text === pending.text) {
      failed.push(
        `a turn failed and its message was sent again: ${pending.notes.join("; ") || "the runtime's error text was not recorded"}`,
      );
      pending = { text: m.text, notes: [] };
      continue;
    }
    if (FAILURE_NOTE.test(m.text)) {
      if (pending) pending.notes.push(capped(oneLine(m.text), 300));
      else failed.push(`a turn failed: ${capped(oneLine(m.text), 300)}`);
      continue;
    }
    flush();
    pending = { text: m.text, notes: [] };
  }
  flush();
  return failed;
}

/** How a session ended, from the block its agent finished with: a fang's report, a reviewer's verdict. */
function sessionOutcome(kind: string, messages: MessageRow[]): string {
  const last = messages.findLast((m) => m.role === "assistant")?.text ?? "";
  if (kind === "chew") {
    const verdict = parseVerdict(last);
    if (!verdict) return "no verdict was read";
    return verdict.verdict === "approve"
      ? "approved"
      : `requested changes (${verdict.findings.length} finding${verdict.findings.length === 1 ? "" : "s"})`;
  }
  const report = parseFangReport(last);
  if (!report) return "no report was read";
  const decisions = report.decisions.length > 0 ? ` Decisions: ${report.decisions.join("; ")}` : "";
  return `reported ${report.status}: ${capped(oneLine(`${report.summary}${decisions}`), 600)}`;
}

/**
 * Every attempt at the card: its runs with their outcome and the reason recorded for it, then each session of those
 * runs (fang, review, verifier) with what it ended as and the turns that failed in it.
 */
function attemptsText(db: HistoryDb, scope: HistoryScope): string {
  const runs = db.all<{
    started_at: string;
    ended_at: string | null;
    outcome: string | null;
    reason: string | null;
  }>(
    `SELECT started_at, ended_at, outcome, reason FROM card_attempts
     WHERE project = ? AND card_id ${OF_CARD} ORDER BY id`,
    scope.project,
    idsOf(db, scope),
  );
  const lines = runs.map(
    (a, i) =>
      `${i + 1}. Card run started ${a.started_at}: ${a.outcome ?? "unfinished"}${a.reason ? `. ${a.reason}` : a.outcome ? ". No reason was recorded." : ""}`,
  );
  for (const s of sessionsOf(db, scope)) {
    if (s.kind !== "fang" && s.kind !== "chew") continue;
    const messages = messagesOf(db, s.id);
    if (messages.length === 0) continue;
    const who = s.kind === "chew" ? `Review session (${s.role})` : `Fang session (${s.role})`;
    lines.push(`- ${who} ${s.id}, started ${s.started_at}: ${sessionOutcome(s.kind, messages)}`);
    for (const f of failedTurns(messages)) lines.push(`  - ${f}`);
  }
  return lines.join("\n");
}

const Blocked = z.object({ blocked: z.string() });

/** Why the card stopped before: what its retry was told, and the stop its recovery recorded. */
function blockedText(db: HistoryDb, scope: HistoryScope): string {
  const parts: string[] = [];
  const retry = db.kvGet(`retry:${scope.project}/${scope.card}`);
  if (retry) {
    try {
      const read = Blocked.safeParse(JSON.parse(retry));
      if (read.success && read.data.blocked.trim()) parts.push(read.data.blocked.trim());
    } catch (e) {
      parts.push(`The card's retry record could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const stop = db.get<{ cause: string; reason: string }>(
    "SELECT cause, reason FROM card_recovery WHERE project = ? AND card_id = ?",
    scope.project,
    scope.card,
  );
  if (stop?.reason.trim() && !parts.some((p) => p.includes(stop.reason.trim())))
    parts.push(`Stopped for ${stop.cause}: ${stop.reason.trim()}`);
  return parts.join("\n\n");
}

function ciText(db: HistoryDb, scope: HistoryScope): string {
  return (db.kvGet(`ci-log:${scope.project}/${scope.card}`) ?? "").trim();
}

/** One section of the rescue brief: its title and its text, secrets masked; empty text when nothing is recorded. */
export interface BriefSection {
  key: BriefSectionKey;
  title: string;
  body: string;
}

const BUILDERS: Record<BriefSectionKey, (db: HistoryDb, scope: HistoryScope) => string> = {
  decisions: decisionsText,
  attempts: attemptsText,
  blocked: blockedText,
  ci: ciText,
};

/** A brief section's text, exactly as the history tool returns it: a cursor into one is a cursor into the other. */
function sectionBody(db: HistoryDb, scope: HistoryScope, key: BriefSectionKey): string {
  return maskSecrets(BUILDERS[key](db, scope));
}

/** The rescue brief's sections that hold something, in the order the brief keeps them. */
export function briefSections(db: HistoryDb, scope: HistoryScope): BriefSection[] {
  return BRIEF_SECTIONS.map((key) => ({ key, title: TITLES[key], body: sectionBody(db, scope, key) })).filter(
    (s) => s.body !== "",
  );
}

function reviewsText(db: HistoryDb, scope: HistoryScope): string {
  return trackedFindings(db, scope)
    .map(
      ({ pr, finding }) =>
        `Pull request #${pr}, ${finding.state} (raised in round ${finding.openedRound}, last judged in round ${finding.updatedRound}): ${sentText(finding)}${finding.why ? `\n   Why ${finding.state}: ${finding.why}` : ""}`,
    )
    .join("\n");
}

function sessionsText(db: HistoryDb, scope: HistoryScope): string {
  return sessionsOf(db, scope)
    .map(
      (s) =>
        `${s.id} ${s.kind} (${s.role}) on ${s.runtime}/${s.tier}: ${s.state}, started ${s.started_at}${s.ended_at ? `, ended ${s.ended_at}` : ""}`,
    )
    .join("\n");
}

function eventsText(db: HistoryDb, scope: HistoryScope): string {
  return db
    .all<{ seq: number; at: string; kind: string; actor: string; data: string }>(
      `SELECT seq, at, kind, actor, data FROM events WHERE project = ? AND card ${OF_CARD} ORDER BY seq`,
      scope.project,
      idsOf(db, scope),
    )
    .map((e) => `${e.seq} [${e.at}] ${e.kind} by ${e.actor}: ${e.data}`)
    .join("\n");
}

/** How many times each card's rescue session read its history, since its tool was made (project/card). */
const retrievals = new Map<string, number>();
const keyOf = (scope: HistoryScope) => `${scope.project}/${scope.card}`;

/** The history reads of the card's rescue session so far; null when it was given no history tool. */
export function historyRetrievals(scope: HistoryScope): number | null {
  return retrievals.get(keyOf(scope)) ?? null;
}

/** Forget the card's count: its rescue round is over and recorded. */
export function forgetRetrievals(scope: HistoryScope): void {
  retrievals.delete(keyOf(scope));
}

export const HISTORY_INPUT = {
  section: z
    .string()
    .max(40)
    .describe(`One of: ${HISTORY_SECTIONS.join(", ")}. "messages" also needs "session".`),
  session: z
    .string()
    .max(80)
    .optional()
    .describe('For "messages": the id of one of this card\'s sessions, as "sessions" lists them.'),
  card: z.string().max(80).optional().describe("Leave it out: only this session's own card can be read."),
};

export const HISTORY_DESCRIPTION =
  "Read the recorded history of the card this rescue round works on, and nothing else: its decisions with their rationale, its attempts, why it was blocked, its CI evidence, its review findings, its sessions, one session's messages, its events. Read-only and paged: pass the cursor an answer or the brief gives for the text that follows.";

/** A read the rescue session may not make; what it is told. */
const refused = (why: string): { refused: string } => ({ refused: `Refused: ${why}` });

/**
 * What one call of the history tool answers, before paging: the section's text, or the refusal of a read outside
 * this card's permitted history (another card, a session of another card, anything else boros holds).
 */
export function readHistory(
  db: HistoryDb,
  scope: HistoryScope,
  input: { section: string; session?: string | undefined; card?: string | undefined },
): { text: string } | { refused: string } {
  if (input.card !== undefined && !cardIds(db, scope).includes(input.card))
    return refused(
      `this rescue session reads the history of card ${scope.card} only; it cannot read card ${input.card}.`,
    );
  const section = HISTORY_SECTIONS.find((s) => s === input.section);
  if (!section)
    return refused(
      `the rescue role may not read "${input.section}". It reads these sections of its own card: ${HISTORY_SECTIONS.join(", ")}.`,
    );
  const empty = (text: string) => text || `Nothing is recorded in "${section}" for card ${scope.card}.`;
  switch (section) {
    case "decisions":
    case "attempts":
    case "blocked":
    case "ci":
      return { text: empty(sectionBody(db, scope, section)) };
    case "reviews":
      return { text: empty(reviewsText(db, scope)) };
    case "sessions":
      return { text: empty(sessionsText(db, scope)) };
    case "events":
      return { text: empty(eventsText(db, scope)) };
    case "messages": {
      if (!input.session)
        return { text: 'Give "session": the id of one of this card\'s sessions ("sessions" lists them).' };
      if (!sessionsOf(db, scope).some((s) => s.id === input.session))
        return refused(
          `session ${input.session} is not a session of card ${scope.card}; this rescue session reads its own card only.`,
        );
      return {
        text: empty(
          messagesOf(db, input.session)
            .map((m) => `[${m.at}] ${m.role}: ${m.text}`)
            .join("\n"),
        ),
      };
    }
  }
}

/** Count one history read of the card's rescue session. */
export function countRetrieval(scope: HistoryScope): void {
  retrievals.set(keyOf(scope), (retrievals.get(keyOf(scope)) ?? 0) + 1);
}

/** The card's rescue session is given its history tool: its reads count from zero. */
export function openRetrievals(scope: HistoryScope): void {
  if (!retrievals.has(keyOf(scope))) retrievals.set(keyOf(scope), 0);
}
