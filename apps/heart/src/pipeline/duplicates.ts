import type { Card, Project } from "@boros/shared";
import type { JudgeAsk, JudgeQuestion } from "../judge/judge";
import type { JudgeAnswer } from "../sessions/protocol";

const STOP = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "does",
  "for",
  "from",
  "in",
  "is",
  "it",
  "its",
  "not",
  "of",
  "on",
  "or",
  "the",
  "to",
  "under",
  "when",
  "with",
]);

/** The words that carry a title's meaning: lower case, no stop words, plurals and -ed/-ing folded. */
function words(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length > 0 && !STOP.has(w))
      .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w)),
  );
}

/** A write scope entry that names more than one file. */
const PATTERN = /[*?[\]{}]/;

/** How much two titles have in common: the shared words, and their share of all the words. */
function overlap(x: string, y: string): { shared: number; ratio: number } {
  const a = words(x);
  const b = words(y);
  const shared = [...a].filter((w) => b.has(w)).length;
  const union = new Set([...a, ...b]).size;
  return { shared, ratio: union > 0 ? shared / union : 0 };
}

/**
 * Whether a fang's finding repeats an open card. In the card's own file, close titles are enough; in another file
 * they must also share at least three meaningful words, so a short, common title ("Unused import") about another
 * file stays a problem of its own.
 */
export function sameProblem(
  finding: { title: string; path: string },
  card: { title: string; writeScope: string[] },
): boolean {
  const { shared, ratio } = overlap(finding.title, card.title);
  const close = ratio >= 0.5;
  if (card.writeScope.includes(finding.path)) return close;
  return close && shared >= 3;
}

/** A problem about to be filed: its title, the files it is about and what shows it. */
export interface Candidate {
  title: string;
  paths: string[];
  evidence: string;
  /**
   * A card somebody planned, not a problem somebody saw: planned work is often worded alike ("Add login API", "Add
   * logout API"), so without a reading only identical words make it the same.
   */
  planned?: boolean;
}

/** An open card, or an item of the sweep ledger, a problem may already be tracked by. */
export type Tracked =
  | { kind: "card"; ref: string; title: string; paths: string[]; card: Card }
  | { kind: "sweep"; ref: string; title: string; paths: string[]; item: number };

export function trackedCard(card: Card): Tracked {
  return { kind: "card", ref: card.id, title: card.title, paths: card.writeScope, card };
}

export function trackedItem(item: { id: number; title: string; path: string }): Tracked {
  return { kind: "sweep", ref: `sweep #${item.id}`, title: item.title, paths: [item.path], item: item.id };
}

/**
 * What the words and files say about a candidate and a tracked problem: the `same` one, a `close` call only a reader
 * can settle, `related` (they share a file) or `different`.
 */
export type Closeness = "same" | "close" | "related" | "different";

export function closeness(c: Candidate, t: { title: string; paths: string[] }): Closeness {
  const { shared, ratio } = overlap(c.title, t.title);
  // A folder or pattern two cards both name says little: only a file both name relates them.
  const sharedEntry = c.paths.some((p) => t.paths.includes(p));
  const sharedFile = c.paths.some((p) => !PATTERN.test(p) && t.paths.includes(p));
  const noFiles = c.paths.length === 0 && t.paths.length === 0;
  const same = c.planned
    ? ratio === 1 && (sharedEntry || noFiles)
    : c.paths.some((path) =>
        sameProblem({ title: c.title, path }, { title: t.title, writeScope: t.paths }),
      ) ||
      (noFiles && ratio === 1);
  if (same) return "same";
  const worded = shared >= 3 && (sharedEntry || ratio >= 0.3);
  if (worded || (sharedFile && shared >= 2)) return "close";
  return sharedFile ? "related" : "different";
}

/** What a candidate matches among the tracked problems: the one it repeats, else one it is related to. */
export interface Match {
  same?: Tracked;
  related?: Tracked;
}

/** At most this many close calls of one candidate reach the judge, the closest first. */
const MAX_JUDGED = 5;
/** A judge that takes longer leaves its close calls as related problems, so a problem is never lost. */
const JUDGE_TIMEOUT_MS = 10 * 60_000;

const SAME = "same";
const RELATED = "related";
const DIFFERENT = "different";
type Ruling = typeof SAME | typeof RELATED | typeof DIFFERENT;

export interface DuplicateJudge {
  judge(ask: JudgeAsk): Promise<JudgeAnswer[]>;
}

function question(id: string, c: Candidate, t: Tracked): JudgeQuestion {
  return {
    id,
    kind: "duplicate-problem",
    text: [
      "boros is about to file a problem. Is it the same problem as the one already tracked below (one fix solves",
      "both, however differently worded), a related but different one, or a different one? Choose `same`, `related`",
      "or `different`. When unsure, choose `related`.",
    ].join("\n"),
    context: [
      `New: ${c.title} (${c.paths.join(", ") || "no file"})`,
      c.evidence,
      "",
      `Tracked as ${t.ref}: ${t.title} (${t.paths.join(", ") || "no file"})`,
      ...(t.kind === "card" ? t.card.acceptance.slice(0, 3) : []),
    ].join("\n"),
    options: [SAME, RELATED, DIFFERENT],
    recommended: RELATED,
  };
}

/** The judge's ruling on one close call; without a clear verdict the two are related, never joined. */
function ruling(answer: JudgeAnswer | undefined): Ruling {
  if (answer?.verdict !== "decide") return RELATED;
  const choice = answer.choice.trim().toLowerCase();
  return choice === SAME || choice === DIFFERENT ? choice : RELATED;
}

/**
 * Matches problems against the ones already tracked (HEART-109): the words and files settle the clear cases, the judge
 * the close ones. Verdicts are remembered, so matching again against a fresh list asks only about what is new.
 */
export class ProblemMatcher {
  private readonly rulings = new Map<string, Ruling>();

  constructor(
    private readonly judge: DuplicateJudge,
    private readonly timeoutMs = JUDGE_TIMEOUT_MS,
  ) {}

  /** Never throws: a judge that fails leaves its close calls as related problems. */
  async match(project: Project, c: Candidate, tracked: Tracked[]): Promise<Match> {
    const found = tracked.map((t) => ({ t, is: closeness(c, t) }));
    const same = found.find((f) => f.is === SAME);
    if (same) return { same: same.t };
    const key = (t: Tracked): string => JSON.stringify([c.title, c.paths, c.evidence, t.ref]);
    const close = found
      .filter((f) => f.is === "close")
      .map((f) => f.t)
      .sort((a, b) => overlap(c.title, b.title).ratio - overlap(c.title, a.title).ratio);
    const unknown = close.filter((t) => !this.rulings.has(key(t))).slice(0, MAX_JUDGED);
    if (unknown.length > 0) {
      const answers = await this.ask(
        project,
        unknown.map((t, i) => question(`duplicate-${i + 1}`, c, t)),
      );
      for (const [i, t] of unknown.entries())
        this.rulings.set(key(t), ruling(answers.find((a) => a.id === `duplicate-${i + 1}`)));
    }
    const judged = close.find((t) => this.rulings.get(key(t)) === SAME);
    if (judged) return { same: judged };
    const related =
      close.find((t) => this.rulings.get(key(t)) !== DIFFERENT) ?? found.find((f) => f.is === RELATED)?.t;
    return related ? { related } : {};
  }

  private async ask(project: Project, questions: JudgeQuestion[]): Promise<JudgeAnswer[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<JudgeAnswer[]>((resolve) => {
      timer = setTimeout(() => resolve([]), this.timeoutMs);
      timer.unref();
    });
    try {
      // No card: the judge of a card waits out a used-up quota, which must not hold up filing.
      const asked = this.judge.judge({ project, card: null, risk: null, questions });
      return await Promise.race([asked.catch(() => []), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
