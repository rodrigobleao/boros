/**
 * Card references (ADR 0035). A card is identified by its GitHub issue, canonically `<repo>#<number>` where `repo`
 * is the name of the project's repository the issue lives in. A card created before that keeps its old `AREA-N` id
 * as an alias, which still resolves to it.
 */

/** A card id from before ADR 0035: `AREA-N`. */
export const LEGACY_CARD_ID = /^[A-Z][A-Z0-9]*-\d+$/;
/** A card's identity: its issue, `<repo>#<number>`. */
export const ISSUE_CARD_ID = /^[a-z0-9][a-z0-9-]*#\d+$/;
/** What a user, a head or a fang may write to name a card: `#12`, `web#12` or an old `WEB-3`. */
export const CARD_REF = /^(?:[a-z0-9][a-z0-9-]*)?#\d+$|^[A-Z][A-Z0-9]*-\d+$/;

/** Card references inside prose: `web#12` and old `WEB-3` ids, never a bare `#12` (it may be a pull request). */
const MENTION = /(?<![\w/#-])(?:[a-z0-9][a-z0-9-]*#\d+|[A-Z][A-Z0-9]*-\d+)(?![\w#])/g;

export type CardRef = { kind: "issue"; repo: string | null; number: number } | { kind: "legacy"; id: string };

/** The canonical id of the card whose issue is `number` in the project's repository `repo`. */
export function issueCardId(repo: string, number: number): string {
  return `${repo}#${number}`;
}

export function isLegacyCardId(id: string): boolean {
  return LEGACY_CARD_ID.test(id);
}

export function isIssueCardId(id: string): boolean {
  return ISSUE_CARD_ID.test(id);
}

/** A reference as written, or null when it names no card. */
export function parseCardRef(text: string): CardRef | null {
  const ref = text.trim();
  if (LEGACY_CARD_ID.test(ref)) return { kind: "legacy", id: ref };
  const m = /^([a-z0-9][a-z0-9-]*)?#(\d+)$/.exec(ref);
  if (!m) return null;
  return { kind: "issue", repo: m[1] ?? null, number: Number(m[2]) };
}

/** The issue number of a canonical id; null for an old id. */
export function issueNumberOf(id: string): number | null {
  const ref = parseCardRef(id);
  return ref?.kind === "issue" ? ref.number : null;
}

/** The repository name of a canonical id; null for an old id. */
export function issueRepoOf(id: string): string | null {
  const ref = parseCardRef(id);
  return ref?.kind === "issue" ? ref.repo : null;
}

/** How a card is shown: `#12` in a single-repo project, `web#12` otherwise; an old id as it is. */
export function displayCardRef(id: string, singleRepo: boolean): string {
  if (!singleRepo || !ISSUE_CARD_ID.test(id)) return id;
  return id.slice(id.indexOf("#"));
}

/**
 * A text with every canonical card id in it (`web#12`) shown as displayCardRef shows it: `#12` in a single-repo
 * project, unchanged otherwise. Old `WEB-3` ids and `owner/repo#12` references stay as written.
 */
export function displayCardRefs(text: string, singleRepo: boolean): string {
  if (!singleRepo) return text;
  return text.replace(ISSUE_MENTION, (id) => displayCardRef(id, true));
}

/** Canonical card ids inside prose, never part of `owner/repo#12` or a longer word. */
const ISSUE_MENTION = /(?<![\w/#-])[a-z0-9][a-z0-9-]*#\d+(?![\w#])/g;

/** A card id as a file or folder name: `web-12` for `web#12` (repositories are lower case, old ids upper case). */
export function fileSafeCardRef(id: string): string {
  return ISSUE_CARD_ID.test(id) ? id.replace("#", "-") : id;
}

/** The card id a file or folder was named after (fileSafeCardRef's inverse). */
export function cardIdOfFileName(name: string): string {
  return /^[a-z0-9][a-z0-9-]*-\d+$/.test(name) ? name.replace(/-(\d+)$/, "#$1") : name;
}

/** The card references named in a text (`web#12`, `WEB-3`), each once, in order. */
export function cardMentions(text: string): string[] {
  return [...new Set(text.match(MENTION) ?? [])];
}

/**
 * The `Closes` line of a pull request: `Closes #12` when the issue is in the pull request's repository,
 * `Closes owner/repo#12` otherwise (both as `owner/repo`).
 */
export function closesLine(issueRepo: string, pullRequestRepo: string, number: number): string {
  return issueRepo === pullRequestRepo ? `Closes #${number}` : `Closes ${issueRepo}#${number}`;
}

export type Resolution<T> = { ok: true; card: T } | { ok: false; reason: string };

/** What resolveCardRef reads of a card: its id and alias, and, for a card still read under an old id, its issue. */
export interface RefTarget {
  id: string;
  alias?: string | undefined;
  repo?: string;
  issue?: { number: number } | undefined;
}

/** Whether a card is issue `number` (of repository `repo`, when given): by its id, or by the issue an old id has. */
function isIssue(card: RefTarget, repo: string | null, number: number): boolean {
  if (isIssueCardId(card.id))
    return repo === null ? issueNumberOf(card.id) === number : card.id === issueCardId(repo, number);
  return card.issue?.number === number && (repo === null || card.repo === repo);
}

/**
 * The card a reference names: `#12` (rejected when two repositories have an issue 12), `web#12`, a canonical id, or
 * an old id that is a card's id or alias. A card still read under its old id is found by its issue too (HEART-141).
 */
export function resolveCardRef<T extends RefTarget>(cards: readonly T[], text: string): Resolution<T> {
  const ref = parseCardRef(text);
  if (!ref)
    return { ok: false, reason: `"${text}" is not a card reference (use #12, repo#12 or an old AREA-N id)` };
  if (ref.kind === "legacy") {
    const card = cards.find((c) => c.id === ref.id) ?? cards.find((c) => c.alias === ref.id);
    return card ? { ok: true, card } : { ok: false, reason: `no card ${ref.id}` };
  }
  if (ref.repo !== null) {
    const id = issueCardId(ref.repo, ref.number);
    const card = cards.find((c) => isIssue(c, ref.repo, ref.number));
    return card ? { ok: true, card } : { ok: false, reason: `no card ${id}` };
  }
  const matches = cards.filter((c) => isIssue(c, null, ref.number));
  const [card, other] = matches;
  if (!card) return { ok: false, reason: `no card #${ref.number}` };
  if (other)
    return {
      ok: false,
      reason: `#${ref.number} is ambiguous: ${matches.map((c) => c.id).join(" and ")}; name the repository (repo#${ref.number})`,
    };
  return { ok: true, card };
}

/** Whether `text` is a bare `#12` that cards of two repositories have (resolveCardRef refuses it). */
export function isAmbiguousCardRef(cards: readonly RefTarget[], text: string): boolean {
  const ref = parseCardRef(text);
  if (ref?.kind !== "issue" || ref.repo !== null) return false;
  return cards.filter((c) => isIssue(c, null, ref.number)).length > 1;
}
