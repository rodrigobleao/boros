import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { cardText, type Family } from "./scope-refresh";

/** A card as the narrowing rule reads it. */
interface Named {
  id: string;
  title: string;
  description?: string;
  acceptance: string[];
}

/** A rule's narrowing of a family to one member, and why. */
export interface RuleNarrowing {
  member: string;
  why: string;
}

/** A member's path without its repository prefix (`boros:docs/a.md` → `docs/a.md`). */
const pathOf = (member: string): string => member.replace(/^[^:/]+:/, "");

/** A file's name up to its first dot: `scope-refresh.test.ts` → `scope-refresh`. */
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Short or generic file names (`index`, `a`) say nothing about which file a card means. */
const MIN_STEM = 4;
const GENERIC = new Set(["index", "main", "readme", "types", "utils", "test", "tests", "spec"]);

/** Why the card's text points at a member, or null when it does not. */
function pointsAt(card: Named, text: string, member: string): string | null {
  const path = pathOf(member);
  const stem = stemOf(path);
  // The card's own changelog fragment (brain/changelog.d/FIX-234.md) or any file named after the card.
  if (stem.toLowerCase() === card.id.toLowerCase()) return `it is ${card.id}'s own file`;
  // An ADR the card cites by number (`ADR 0062`, `ADR 62`).
  const adr = /(?:^|\/)adr\/(\d+)-[^/]*$/i.exec(path);
  if (adr?.[1]) {
    const n = Number(adr[1]);
    for (const m of text.matchAll(/\bADR[\s-]*(\d+)\b/gi))
      if (Number(m[1]) === n) return `the card cites ADR ${m[1]}`;
  }
  // Its file name in the card's text, as written or with spaces for its dashes (`scope refresh` for scope-refresh).
  const lower = stem.toLowerCase();
  if (lower.length < MIN_STEM || GENERIC.has(lower)) return null;
  const words = lower
    .split(/[-_]+/)
    .filter((w) => w !== "")
    .map(escapeRegExp);
  const pattern = new RegExp(`(^|[^\\w-])${words.join("[-_ ]")}($|[^\\w-])`, "i");
  return pattern.test(text) ? `the card's text names ${stem}` : null;
}

/**
 * A folder family a card's text points at exactly one member of (FIX-234): by the member's file name, as the card's
 * own changelog fragment or file, or as an ADR the card cites. Decided by rule, without a model session. Null when
 * no member, or more than one, is pointed at: those go to the narrowing session.
 */
export function ruleNarrowing(card: Named, family: Family): RuleNarrowing | null {
  const text = cardText(card);
  const hits = family.members.flatMap((member) => {
    const why = pointsAt(card, text, member);
    return why ? [{ member, why }] : [];
  });
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/** How many lines of each candidate file a narrowing session reads. */
export const EXCERPT_LINES = 6;
/** The most bytes read of each file: a narrowing reads a file's head, never the file. */
const EXCERPT_BYTES = 2_048;

/**
 * The first lines of a family member in its repository's checkout, for the narrowing session; null when the file
 * cannot be read (it is then listed without them).
 */
export function firstLines(repoPath: string, member: string, lines = EXCERPT_LINES): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(join(repoPath, pathOf(member)), "r");
    const buf = Buffer.alloc(EXCERPT_BYTES);
    const n = readSync(fd, buf, 0, EXCERPT_BYTES, 0);
    return buf
      .subarray(0, n)
      .toString("utf8")
      .split("\n")
      .slice(0, lines)
      .map((l) => l.slice(0, 200))
      .join("\n")
      .trimEnd();
  } catch {
    // A file a merge removed since the folder was listed, or an unreadable one: listed by its path alone.
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
