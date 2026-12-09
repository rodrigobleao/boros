import {
  type Card,
  cardMentions,
  type Decision,
  type DigestItem,
  type DigestKind,
  type InterviewOutcome,
  issueCardId,
  type RunKind,
  type RunSummary,
  type RunTokens,
} from "@boros/shared";

/** A card a run names. */
export interface RunCardRef {
  card: string;
  title: string;
}

/** A run as recorded while it lasts. */
export interface RunRecord {
  id: number;
  project: string;
  kind: RunKind;
  startedAt: string;
  endedAt: string;
  /** Lick all: the cards it queued, in order. */
  cards: RunCardRef[];
  /** Lick all: interviews that failed, and why. */
  failures: Array<{ card: string; why: string }>;
}

/** What the heart knows when a run ends, read fresh. */
export interface RunFacts {
  /** The project's cards as they are now. */
  cards: Card[];
  /** Provisional decisions nobody swapped. */
  decisions: Decision[];
  /** Cards merged during the run. */
  merged: RunCardRef[];
  /** Cards that had model calls during the run (they ran). */
  ran: string[];
  /** Why each blocked or parked card stopped, by card id. */
  why: Record<string, string>;
  /** The tokens the project used during the run. */
  tokens: RunTokens;
  /** Why each Ready card did not run, one line each (as the digest says it). */
  idle: string[];
}

export const NO_TOKENS: RunTokens = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
  costUsd: null,
};

const PARKED = new Set<Card["status"]>(["needs_decision", "awaiting_approval"]);
/** A bare `#12` in a card's text: an issue of the card's own repository (ADR 0035). */
const OWN_ISSUE = /(?<![\w/#-])#(\d+)(?![\w#])/g;

const within = (at: string, run: Pick<RunRecord, "startedAt" | "endedAt">) =>
  at >= run.startedAt && at <= run.endedAt;

const ref = (c: Pick<Card, "id" | "title">): RunCardRef => ({ card: c.id, title: c.title });

/** The cards a card's title or description names. */
function mentions(card: Card): Set<string> {
  const text = `${card.title}\n${card.description ?? ""}`;
  const own = [...text.matchAll(OWN_ISSUE)].map((m) => issueCardId(card.repo, Number(m[1])));
  return new Set([...cardMentions(text), ...own]);
}

/** Whether the references hold the card's id or its old id. */
function named(refs: Set<string>, card: Card): boolean {
  return refs.has(card.id) || (card.alias !== undefined && refs.has(card.alias));
}

/**
 * What boros did about a blocked card: the cards it created for it during the run, otherwise that it stopped the
 * card and left the handoff on its issue.
 */
function blockedAction(card: Card, created: Card[]): string {
  const forIt = created.filter((c) => c.id !== card.id && named(mentions(c), card)).map((c) => c.id);
  return forIt.length > 0
    ? `boros created ${forIt.join(", ")} for it`
    : "boros stopped it and left the handoff on its issue; retry it once the cause is fixed";
}

function outcomeOf(card: Card | undefined, failed: boolean): { outcome: InterviewOutcome; status: string } {
  if (!card) return { outcome: "other", status: "gone" };
  if (failed && card.status === "backlog") return { outcome: "gave_up", status: card.status };
  if (card.status === "backlog") return { outcome: "backlog", status: card.status };
  if (card.status === "cancelled") return { outcome: "cancelled", status: card.status };
  return { outcome: "promoted", status: card.status };
}

/** What comes after an eat, one line each. */
function nextLines(facts: RunFacts, blocked: number, needsYou: number): string[] {
  const lines = facts.idle.map((l) => `Ready: ${l}`);
  if (needsYou > 0) lines.push(`${needsYou} card(s) wait for you: answer them so they continue.`);
  if (blocked > 0) lines.push(`${blocked} blocked card(s): retry them once their cause is fixed.`);
  const backlog = facts.cards.filter((c) => c.status === "backlog").length;
  if (backlog > 0) lines.push(`${backlog} backlog card(s): \`lick all\` interviews them.`);
  if (lines.length === 0) lines.push("Nothing is left to run: plan new cards in the project's chat.");
  return lines;
}

/** A run's summary from what it recorded and what the heart knows when it ends; no digest item attached yet. */
export function buildRunSummary(run: RunRecord, facts: RunFacts): RunSummary {
  const byId = new Map(facts.cards.map((c) => [c.id, c]));
  const createdCards = facts.cards
    .filter((c) => within(c.createdAt, run))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const created = createdCards.map((c) => ({
    ...ref(c),
    kind:
      c.type === "fix" || (c.alias ?? c.id).startsWith("FIX-") ? ("fix" as const) : ("follow-up" as const),
    status: c.status,
  }));
  const decisions = facts.decisions
    .filter((d) => d.status === "provisional" && !d.supersededBy && within(d.createdAt, run))
    .filter((d) => run.kind === "eat" || d.origin === "judge")
    .map((d) => ({
      id: d.id,
      card: d.card,
      question: d.question,
      choice: d.choice,
      confidence: d.confidence,
      door: d.door,
      item: null,
    }));
  const why = (id: string) => facts.why[id] ?? "no reason recorded";
  const base = {
    id: run.id,
    project: run.project,
    kind: run.kind,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    seen: false,
    created,
    decisions,
    merged: [],
    blocked: [],
    needsYou: [],
    tokens: facts.tokens,
    next: [],
    interviewed: [],
    failures: [],
    ready: [],
  } satisfies RunSummary;

  if (run.kind === "eat") {
    const ran = new Set(facts.ran);
    const blocked = facts.cards
      .filter((c) => c.status === "blocked" && ran.has(c.id))
      .map((c) => ({ ...ref(c), cause: why(c.id), action: blockedAction(c, createdCards), item: null }));
    const needsYou = facts.cards
      .filter((c) => PARKED.has(c.status))
      .map((c) => ({ ...ref(c), status: c.status, why: why(c.id), item: null }));
    return {
      ...base,
      merged: facts.merged,
      blocked,
      needsYou,
      next: nextLines(facts, blocked.length, needsYou.length),
    };
  }

  const failed = new Map(run.failures.map((f) => [f.card, f.why]));
  return {
    ...base,
    interviewed: run.cards.map((q) => ({
      ...q,
      ...outcomeOf(byId.get(q.card), failed.has(q.card)),
    })),
    failures: run.failures.map((f) => ({
      card: f.card,
      title: byId.get(f.card)?.title ?? run.cards.find((q) => q.card === f.card)?.title ?? f.card,
      why: f.why,
      item: null,
    })),
    ready: facts.cards.filter((c) => c.status === "ready").map(ref),
  };
}

/**
 * The summary with the open digest item behind each entry, so acting on it there acknowledges it in the digest; an
 * entry whose item was acknowledged (or never existed) has none.
 */
export function withDigestItems(summary: RunSummary, items: DigestItem[]): RunSummary {
  const find = (kind: DigestKind, ref: string) => items.find((i) => i.kind === kind && i.ref === ref) ?? null;
  return {
    ...summary,
    decisions: summary.decisions.map((d) => ({ ...d, item: find("decision", d.id) })),
    blocked: summary.blocked.map((b) => ({ ...b, item: find("failure", b.card) })),
    needsYou: summary.needsYou.map((n) => ({ ...n, item: find("parked", n.card) })),
    failures: summary.failures.map((f) => ({ ...f, item: find("failure", f.card) })),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Tokens in a short form: 950, 12.3k, 1.2M. */
export function tokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** A summary in one line, for its notification. */
export function runSummaryLine(s: RunSummary): string {
  if (s.kind === "eat")
    return [
      `merged ${s.merged.length}`,
      `blocked ${s.blocked.length}`,
      `created ${s.created.length}`,
      `${plural(s.decisions.length, "decision")} to audit`,
      `${s.needsYou.length} need you`,
      `${tokenCount(s.tokens.total)} tokens`,
    ].join(" · ");
  const count = (o: InterviewOutcome) => s.interviewed.filter((i) => i.outcome === o).length;
  return [
    `interviewed ${s.interviewed.length}: ${count("promoted")} promoted, ${count("cancelled")} cancelled`,
    `created ${s.created.length}`,
    `${plural(s.decisions.length, "judge decision")} to audit`,
    plural(s.failures.length, "failure"),
    `${s.ready.length} Ready`,
  ].join(" · ");
}
