import type { ChewVerdict, FindingClass, ReviewFinding } from "../sessions/protocol";

/**
 * How review rounds converge (boros#1279, ADR 0092): a finding keeps one identity across rounds (its file, its anchor
 * and its claim), the heart checks each earlier finding's anchor against the committed code, and on every review of a
 * pull request after the first, new findings that are not essential are deferred to the sweep ledger instead of
 * sending the card back.
 */

/**
 * The classes that block on every round: a bug, a security problem, an acceptance criterion not met, a document the
 * change makes untrue (fixed in the same pull request, never left to another card).
 */
export const ESSENTIAL_CLASSES: ReadonlySet<FindingClass> = new Set<FindingClass>([
  "correctness",
  "security",
  "acceptance",
  "docs",
]);

/** Whether a finding blocks on any round. A finding without a class is read as essential: no bug merges unnoticed. */
export function isEssential(f: Pick<ReviewFinding, "class">): boolean {
  return f.class === undefined || ESSENTIAL_CLASSES.has(f.class);
}

/** A finding's class as the review shows it. */
export function classLabel(f: Pick<ReviewFinding, "class">): string {
  return f.class ?? "unclassified";
}

/** A claim as two rounds compare it: lower case, spacing collapsed, without its final punctuation. */
export function normalisedClaim(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!\s]+$/, "");
}

/** One line of code or evidence, normalised: line-number prefix (`12:`), diff marker and spacing dropped. */
function normalisedLine(line: string): string {
  return line
    .replace(/^\s*\d+\s*[:|]\s?/, "")
    .replace(/^[+-](?![+-])/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The lines a finding's evidence quotes, normalised, without lines too short to tell anything apart. */
export function anchorLines(evidence: string | undefined): string[] {
  if (!evidence) return [];
  return evidence
    .split("\n")
    .map(normalisedLine)
    .filter((l) => l.length >= 3);
}

type Placed = Pick<ReviewFinding, "file" | "line" | "evidence">;

/**
 * Whether two findings point at the same code: the same file, and every line one of them quotes is quoted by the other
 * (a line shared by two different quotes, such as `return result;`, is not enough); when neither quotes code, the
 * same line. A reviewer rewording its finding between rounds keeps its anchor, so the finding keeps its identity.
 */
export function sameAnchor(a: Placed, b: Placed): boolean {
  if (!a.file || a.file !== b.file) return false;
  const quotedA = new Set(anchorLines(a.evidence));
  const quotedB = new Set(anchorLines(b.evidence));
  if (quotedA.size > 0 || quotedB.size > 0) {
    if (quotedA.size === 0 || quotedB.size === 0) return false;
    const [small, large] = quotedA.size <= quotedB.size ? [quotedA, quotedB] : [quotedB, quotedA];
    return [...small].every((l) => large.has(l));
  }
  return a.line !== undefined && a.line === b.line;
}

/** Whether a quoted piece of code is in a file's text: in one of its lines, whole or in part. */
function inText(quoted: string, lines: string[]): boolean {
  return lines.some((l) => l.includes(quoted));
}

/**
 * The finding's anchor: the quoted lines that really are in its file now (whole lines or parts of one). Prose in the
 * evidence is left out, so a finding quoting no code has no anchor and is never found gone. `text` is the file's
 * committed content, null or undefined when it is missing or unreadable.
 */
export function presentAnchor(evidence: string | undefined, text: string | null | undefined): string[] {
  if (!text) return [];
  const lines = text.split("\n").map(normalisedLine);
  return anchorLines(evidence).filter((l) => inText(l, lines));
}

/**
 * Whether the code an anchor records is gone from its file: the file was deleted, or none of the anchor's lines is in
 * it any more, whole or in part. False for an empty anchor: nothing was seen, so nothing can be gone.
 */
export function anchorGone(anchor: string[], text: string | null): boolean {
  if (anchor.length === 0) return false;
  if (text === null) return true;
  const lines = text.split("\n").map(normalisedLine);
  return !anchor.some((l) => inText(l, lines));
}

/**
 * A finding's file when it is a literal path inside the repository: never absolute, never `..` or `.git`, never a
 * glob. Anything else a reviewer writes is never read nor recorded as a path.
 */
export function plainPath(file: string | undefined): string | null {
  if (!file) return null;
  const path = file.replace(/^\.\//, "");
  if (path.startsWith("/") || /[\\*?[\]{}]/.test(path)) return null;
  if (path.split("/").some((s) => s === ".." || s === "" || s === "." || s === ".git")) return null;
  return path;
}

/** An earlier finding as the anchor check reads it. */
export interface EarlierAnchor {
  id: number;
  state: string;
  file?: string;
  anchor?: string[];
}

/**
 * The earlier findings still open or disputed whose anchor is gone from the committed code (boros#1279): the reviewer
 * did not raise them again nor say they are still open, so they are fixed. `read` gives a file's committed text, null
 * when it is not in the tree, undefined when it cannot be read.
 */
export async function anchorsGone(
  earlier: EarlierAnchor[],
  verdict: ChewVerdict,
  raised: ReviewFinding[],
  read: (file: string) => Promise<string | null | undefined>,
): Promise<number[]> {
  const gone: number[] = [];
  for (const old of earlier) {
    if (old.state !== "open" && old.state !== "disputed") continue;
    if (raised.some((f) => f.previous === old.id)) continue;
    if (verdict.previous?.some((p) => p.finding === old.id && p.state === "open")) continue;
    const file = plainPath(old.file);
    if (!file || !old.anchor?.length) continue;
    const text = await read(file);
    if (text !== undefined && anchorGone(old.anchor, text)) gone.push(old.id);
  }
  return gone;
}

/**
 * Split a round's raised findings into those the round judges and those it may defer. On a pull request's first review
 * nothing is deferred. Later, a new finding (one about no earlier finding) may be deferred when it is a nit, or
 * blocking but not essential; pre-existing problems keep their own path (follow-up cards).
 */
export function deferral(
  firstReview: boolean,
  raised: ReviewFinding[],
): { kept: ReviewFinding[]; deferred: ReviewFinding[] } {
  if (firstReview) return { kept: raised, deferred: [] };
  const kept: ReviewFinding[] = [];
  const deferred: ReviewFinding[] = [];
  for (const f of raised) {
    const fresh = f.previous === undefined;
    const minor = f.severity === "nit" || (f.severity === "blocking" && !isEssential(f));
    if (fresh && minor) deferred.push(f);
    else kept.push(f);
  }
  return { kept, deferred };
}

/** A deferred finding and where it went: a new sweep item, or the sweep item or card it joined. */
export interface DeferredFinding {
  finding: ReviewFinding;
  filed: string;
}
