import type { ChewVerdict, FindingClass, ReviewFinding } from "../sessions/protocol";

/**
 * How review rounds converge (boros#1279, ADR 0092): a finding keeps one identity across rounds (its file, its anchor
 * and its claim), the heart checks each earlier finding's anchor against the code as it is now, and on every review
 * of a pull request after the first, new findings that are not essential are deferred to the sweep ledger instead of
 * sending the card back.
 */

/** The classes that block on every round: a bug, a security problem, an acceptance criterion not met. */
export const ESSENTIAL_CLASSES: ReadonlySet<FindingClass> = new Set<FindingClass>([
  "correctness",
  "security",
  "acceptance",
]);

/** Whether a finding blocks on any round. A finding without a class is read as essential: no bug merges unnoticed. */
export function isEssential(f: Pick<ReviewFinding, "class">): boolean {
  return f.class === undefined || ESSENTIAL_CLASSES.has(f.class);
}

/** A finding's class as the review shows it. */
export function classLabel(f: Pick<ReviewFinding, "class">): string {
  return f.class ?? "unclassified";
}

/**
 * The code lines a finding's evidence quotes, normalised: line-number prefixes (`12:`), diff markers and spacing
 * dropped, and lines too short to tell anything apart left out.
 */
export function anchorLines(evidence: string | undefined): string[] {
  if (!evidence) return [];
  return evidence
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*\d+\s*[:|]\s?/, "")
        .replace(/^[+-](?![+-])/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((l) => l.length >= 3);
}

type Placed = Pick<ReviewFinding, "file" | "line" | "evidence">;

/**
 * Whether two findings point at the same code: the same file, and quoted code in common, or, when neither quotes
 * code, the same line. A reviewer rewording its finding between rounds keeps its anchor, so the finding keeps its
 * identity.
 */
export function sameAnchor(a: Placed, b: Placed): boolean {
  if (!a.file || a.file !== b.file) return false;
  const quotedA = anchorLines(a.evidence);
  const quotedB = new Set(anchorLines(b.evidence));
  if (quotedA.length > 0 || quotedB.size > 0) return quotedA.some((l) => quotedB.has(l));
  return a.line !== undefined && a.line === b.line;
}

/**
 * Whether the code an earlier finding quoted is gone from its file: the file was deleted, or none of the quoted lines
 * is in it any more. False when the finding quotes no code (nothing to check) or the file cannot be read safely.
 * `text` is the file's current content, or null when it does not exist.
 */
export function anchorGone(f: Placed, text: string | null): boolean {
  const quoted = anchorLines(f.evidence);
  if (!f.file || quoted.length === 0) return false;
  if (text === null) return true;
  const lines = new Set(anchorLines(text));
  return !quoted.some((l) => lines.has(l));
}

/** A finding's file when it is a plain path inside the repository (never absolute, never `..`). */
export function plainPath(file: string | undefined): string | null {
  if (!file) return null;
  const path = file.replace(/^\.\//, "");
  if (path.startsWith("/") || path.split("/").some((s) => s === ".." || s === "" || s === ".git"))
    return null;
  return path;
}

/** An earlier finding as the anchor check reads it. */
export interface EarlierAnchor extends Placed {
  id: number;
  state: string;
}

/**
 * The earlier findings still open or disputed whose anchor code is gone (boros#1279): the reviewer did not raise them
 * again nor say they are still open, so they are fixed. `read` gives a file's current text, null when it is missing,
 * undefined when it cannot be read.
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
    if (!file) continue;
    const text = await read(file);
    if (text !== undefined && anchorGone(old, text)) gone.push(old.id);
  }
  return gone;
}

/**
 * Split a round's raised findings into those the round judges and those it defers. On a pull request's first review
 * nothing is deferred. Later, a new finding (one about no earlier finding) is deferred when it is a nit, or blocking
 * but not essential; pre-existing problems keep their own path (follow-up cards).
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

/** A deferred finding and where it went: `sweep item #12`, a follow-up card, or why it was only posted. */
export interface DeferredFinding {
  finding: ReviewFinding;
  filed: string;
}
