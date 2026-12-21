import { Acceptance, Card, fileSafeCardRef, LEGACY_CARD_ID, type Project, WriteScope } from "@boros/shared";
import picomatch from "picomatch";
import { z } from "zod";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { Git } from "../git";
import { cardFacts } from "../judge/judge";
import { isLongTerm } from "../scheduler/promotion";
import { parseScope } from "../scheduler/scope";
import { overCap } from "../scheduler/scope-cap";
import { isGlob } from "../scheduler/scope-refresh";
import type { SessionManager } from "../sessions/manager";
import { findCardBranch } from "./recovery";
import { scopeMatcher } from "./write-request";

/**
 * Replan (HEART-114, brain/protocols/replan.md): the one routine that splits a Ready card into smaller cards. A
 * planning session reads the card and answers with its pieces; the heart checks them and saves them. The scheduler
 * calls it for a card above scheduler.scopeCap before it starts; any other caller (the autopilot's escalation ladder,
 * nightly grooming) calls this same function through the heart's `replan` hook, never a copy of it.
 */

/**
 * A write scope entry a piece shares with another piece (boros#1299): every file is written by exactly one piece, unless
 * the pieces that list it say which one owns it. `owner` is the owning piece's place in the list, from 1.
 */
export const SharedEntry = z.object({ entry: z.string().min(1), owner: z.number().int().min(1) });
export type SharedEntry = z.infer<typeof SharedEntry>;

/** One piece of a split card, as the session gives it. */
export const ReplanPiece = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4_000).optional(),
  acceptance: Acceptance,
  writeScope: WriteScope,
  /** Entries of this piece's write scope another piece owns (boros#1299). */
  shared: z.array(SharedEntry).optional(),
});
export type ReplanPiece = z.infer<typeof ReplanPiece>;

export const ReplanAnswer = z.object({ pieces: z.array(ReplanPiece).min(2).max(10) });

/** A replan session's answer of one piece: the card has no smaller split (ADR 0117). */
const OnePiece = z.object({ pieces: z.array(ReplanPiece).length(1) });

export interface ReplanDeps {
  sessions: Pick<SessionManager, "start" | "send" | "end">;
  /** brain/protocols/replan.md. */
  protocol: () => string;
  backend: Pick<CardsBackend, "listCards" | "createCard" | "updateCard" | "comment">;
  cardIds: Pick<CardIds, "assign" | "release">;
  /** The heart's copy of a saved card (and its lease) follows the issue. */
  cached: (project: Project, card: Card) => void;
  /** Record a change in the undo log (ADR 0026), with the card as it was before (null for a new card). */
  audit: (
    project: string,
    card: string,
    action: "create_cards" | "update_card",
    summary: string,
    before: Card | null,
  ) => void;
  /** The risk a new piece gets in its project. */
  risk: (card: Card, project: string) => Card["risk"];
  /** Where each piece's siblings are kept (FIX-222): its runs read them. */
  db: Pick<Db, "kvGet" | "kvSet">;
  now: () => Date;
  warn: (message: string) => void;
  /**
   * The implied write scope (FIX-229, heart/card-changes.ts impliedScopeOf): what a piece's entries imply, and the
   * entries the cap counts. Without it, a piece gets nothing added and every entry counts.
   */
  implied?: PieceImplied;
  /**
   * The files the card's branch already changed (boros#1299): the first piece keeps that branch and owns them. Without
   * it, they are read from the card's recorded branch in its repository (branchWork).
   */
  branchFiles?: (project: Project, card: Card) => Promise<string[]>;
  /**
   * The most pieces this replan may make, the card itself included (nightly grooming's daily card cap, ADR 0104): an
   * answer with more is refused and asked again, and no card is created. Without it, the answer's own limit holds.
   */
  maxPieces?: number;
  /**
   * Whether a card that depended on the split card may be moved to wait for its last piece (nightly grooming changes
   * only Ready and backlog cards, ADR 0104). A card it refuses is left as it is: it still depends on the split card.
   * Asked right before that card is changed. Without it, every open dependent moves.
   */
  moves?: (dependent: Card) => boolean;
  /**
   * Asked once, before any card is created, with how many new cards the split makes and when they are created: why the
   * split may not be saved (the daily card cap is reached), or null. A refused split creates and changes nothing.
   */
  admit?: (newCards: number, at: Date) => string | null;
  /**
   * Keep the new pieces of a backlog card in the backlog, in its lane (nightly grooming never promotes, ADR 0104).
   * Without it they are Ready, as the scheduler's promotion of a card above the cap expects (FIX-225).
   */
  keepParked?: boolean;
}

/** A card as the implied write scope rules read it. */
interface ScopedCard {
  id: string;
  repo: string;
  writeScope: readonly string[];
}

/** What the replan needs of the implied write scope rules. */
export interface PieceImplied {
  /** The write scope with what its entries imply appended. */
  add: (card: ScopedCard) => string[];
  /** The entries scheduler.scopeCap counts. */
  countable: (card: ScopedCard) => string[];
}

/**
 * The pieces of the same split as a card (FIX-222), kept under its id: a card split after an earlier run keeps that
 * run's work on its branch, files its sibling pieces now own included, and its next fang must leave those alone.
 */
export const SplitRecord = z.object({
  /** The card that was split (its id stays with the first piece). */
  from: z.string(),
  siblings: z.array(
    z.object({
      id: z.string(),
      writeScope: z.array(z.string()),
      /** What the sibling adds, kept for a split whose branch already held work (boros#1299). */
      title: z.string().optional(),
    }),
  ),
  /**
   * The files the split card's branch already changed, kept by the piece that inherits the branch (boros#1299): its
   * work on them stays, and nothing restores or deletes them. Only on that piece's record.
   */
  kept: z.array(z.string()).optional(),
  /** Entries this piece shares with a sibling that owns them (boros#1299). */
  shared: z.array(z.object({ entry: z.string(), owner: z.string() })).optional(),
});
export type SplitRecord = z.infer<typeof SplitRecord>;

/** The kv key of a card's split record. */
export const splitKey = (project: string, card: string): string => `split-of:${project}/${card}`;

/** The split a card is a piece of, or null when it is none. */
export function readSplit(db: Pick<Db, "kvGet">, project: string, card: string): SplitRecord | null {
  const raw = db.kvGet(splitKey(project, card));
  if (!raw) return null;
  try {
    const parsed = SplitRecord.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not JSON: the heart wrote it, so this never happens; the card then runs as if it were not split.
    return null;
  }
}

/**
 * Keep each piece's siblings. A piece split again keeps the siblings of its earlier split too, the newest scope of a
 * sibling winning.
 */
function saveSplit(
  db: Pick<Db, "kvGet" | "kvSet">,
  project: string,
  from: string,
  pieces: Card[],
  extra: { kept: string[]; shared: Map<string, Array<{ entry: string; owner: string }>> },
): void {
  const withWork = extra.kept.length > 0;
  for (const [i, piece] of pieces.entries()) {
    const earlier = readSplit(db, project, piece.id);
    const now = pieces
      .filter((p) => p.id !== piece.id)
      .map((p) => ({ id: p.id, writeScope: p.writeScope, ...(withWork ? { title: p.title } : {}) }));
    const siblings = [
      ...(earlier?.siblings ?? []).filter((e) => !now.some((n) => n.id === e.id) && e.id !== piece.id),
      ...now,
    ];
    // The piece that inherits the branch keeps its work, also across a later split of that piece.
    const kept = [...new Set([...(earlier?.kept ?? []), ...(i === 0 ? extra.kept : [])])];
    const shared = extra.shared.get(piece.id) ?? [];
    const record: SplitRecord = {
      from,
      siblings,
      ...(kept.length > 0 ? { kept } : {}),
      ...(shared.length > 0 ? { shared } : {}),
    };
    db.kvSet(splitKey(project, piece.id), JSON.stringify(record));
  }
}

/**
 * Which sibling piece owns a file (its write scope covers it, the card's own does not), or null. The card's own scope
 * wins: a file both may write is the card's.
 */
export function siblingOwner(
  split: SplitRecord,
  card: Pick<Card, "repo" | "writeScope">,
): (file: string) => string | null {
  const own = scopeMatcher(card);
  const owners = split.siblings.map((s) => ({
    id: s.id,
    match: scopeMatcher({ repo: card.repo, writeScope: s.writeScope }),
  }));
  return (file) => (own(file) ? null : (owners.find((o) => o.match(file))?.id ?? null));
}

/**
 * The fang brief's section on a split card's sibling pieces: who owns which files, and to leave them alone. The piece
 * that inherits a branch with work (boros#1299) is told that work is kept and what the later pieces add, never to
 * restore or delete anything.
 */
export function splitBrief(split: SplitRecord, cardId: string): string {
  const shared = (split.shared ?? []).map((s) => `${s.entry} (owned by ${s.owner})`);
  const sharedLine =
    shared.length > 0
      ? [
          `These files are shared with a sibling piece that owns them: ${shared.join(", ")}. Change in them only what ${cardId} needs.`,
        ]
      : [];
  if (split.kept && split.kept.length > 0)
    return [
      "## Work kept from before this card's split",
      `${split.from} was split into smaller cards (replan) after its branch already held work; ${cardId} is the piece that keeps that branch. The existing work on these files is kept and is this piece's own: ${split.kept.join(", ")}. Build on it: never revert it, and never remove a file the branch added unless this card says so.`,
      ...(split.siblings.length > 0
        ? [
            "The later pieces add the rest, each in its own run:",
            ...split.siblings.map(
              (s) => `- ${s.id}${s.title ? ` (${s.title})` : ""}: ${s.writeScope.join(", ")}`,
            ),
            "Leave their files alone: their work is theirs to do.",
          ]
        : []),
      ...sharedLine,
    ].join("\n");
  if (split.siblings.length === 0) return sharedLine.join("\n");
  return [
    "## Sibling pieces of this card's split",
    `${split.from} was split into smaller cards (replan); ${cardId} is one piece. These files moved to its sibling pieces, which implement them in their own runs:`,
    ...split.siblings.map((s) => `- ${s.id}: ${s.writeScope.join(", ")}`),
    "Leave those files alone. If your branch already changed them (an earlier run did the whole card), restore them to the merge base's version, `git checkout $(git merge-base HEAD <default branch>) -- <file>` (or delete a file the merge base lacks), rather than finishing their work here. boros restores them by itself otherwise.",
    ...sharedLine,
  ].join("\n");
}

/**
 * What a replan came to. `unsplittable`: the session gave one piece, so the card cannot be split; never an error, the
 * caller treats it like a card that writes one file (ADR 0117).
 */
export type ReplanResult =
  | { ok: true; pieces: Card[]; dependents: string[] }
  | { ok: false; reason: string; unsplittable?: true };

/** The fenced JSON block a replan session ends with, or null. */
function lastReplanBlock(text: string): unknown {
  const re = /```boros-replan\s*\n([\s\S]*?)\n```/g;
  let last: string | null = null;
  for (const m of text.matchAll(re)) last = m[1] ?? null;
  if (last === null) return null;
  try {
    return JSON.parse(last);
  } catch {
    // Not JSON: the session is asked once more.
    return null;
  }
}

/**
 * Why a split may not be saved, or null: every piece within the cap, and no piece writes a path the card could not
 * (a glob only when the card had it, a path only when the card's scope covers it). The first piece's `inherited`
 * files (already changed on the card's branch) do not count toward the cap.
 */
export function checkPieces(
  card: Card,
  pieces: ReplanPiece[],
  cap: number,
  implied?: Pick<PieceImplied, "countable">,
  inherited: readonly string[] = [],
): string | null {
  const inScope = withinScope(card);
  const problems: string[] = [];
  for (const [i, p] of pieces.entries()) {
    // A later piece that listed only the branch's files has nothing left once the first piece keeps them (boros#1299).
    if (p.writeScope.length === 0)
      problems.push(
        `piece ${i + 1} has no write scope left: every file it listed is already changed on the card's branch, which the first piece keeps; give its work to the first piece or give it files still to do`,
      );
    // Implied entries (FIX-229) never count toward the cap, even when the piece lists them.
    // The files the branch already changed, which the first piece keeps, never count either (boros#1299): a branch
    // wider than the cap would otherwise make every answer fail.
    const scope = i === 0 ? p.writeScope.filter((e) => !inherited.includes(e)) : p.writeScope;
    const counted = implied
      ? implied.countable({ id: `${pieceArea(card)}-?${i + 1}`, repo: card.repo, writeScope: scope })
      : scope;
    if (overCap(counted, cap))
      problems.push(`piece ${i + 1} has ${new Set(counted).size} write scope entries, above ${cap}`);
    for (const entry of p.writeScope) {
      // A piece placeholder (`FIX-?2`) is an id to come, not a pattern: the path it names is checked.
      if (!inScope(entry.replace(PIECE_PLACEHOLDER, "PIECE-0")))
        problems.push(`piece ${i + 1} writes ${entry}, outside ${card.id}'s write scope`);
    }
  }
  problems.push(...overlapProblems(card, pieces));
  return problems.length > 0 ? problems.join("; ") : null;
}

/**
 * Why pieces' write scopes overlap (boros#1299): a file written by two pieces must be marked shared, with its owner, in
 * every piece but the owner. Entries naming a piece placeholder name each piece's own file and never overlap.
 */
function overlapProblems(card: Card, all: ReplanPiece[]): string[] {
  const problems: string[] = [];
  // An entry outside the card's scope is refused already: only the others can overlap.
  const inScope = withinScope(card);
  const pieces = all.map((p) => ({
    ...p,
    writeScope: p.writeScope.filter((e) => inScope(e.replace(PIECE_PLACEHOLDER, "PIECE-0"))),
  }));
  const covers = pieces.map((p) => {
    const scopes = p.writeScope.map((w) => parseScope(w, card.repo));
    return (entry: string): boolean => {
      const { repo, glob } = parseScope(entry, card.repo);
      if (p.writeScope.includes(entry)) return true;
      return !isGlob(glob) && scopes.some((s) => s.repo === repo && picomatch(s.glob, { dot: true })(glob));
    };
  });
  // The owner writes a shared entry when it covers it or, for a glob, writes a file the glob covers.
  const ownerWrites = (owner: number, entry: string): boolean =>
    Boolean(covers[owner]?.(entry)) ||
    (pieces[owner]?.writeScope ?? []).some((e) => !isGlob(e) && matchesEntry(card, entry, e));
  for (const [i, p] of pieces.entries()) {
    for (const s of p.shared ?? []) {
      if (!(all[i]?.writeScope ?? []).includes(s.entry))
        problems.push(`piece ${i + 1} shares ${s.entry}, which is not in its write scope`);
      else if (s.owner === i + 1 || s.owner > pieces.length)
        problems.push(`piece ${i + 1} shares ${s.entry} with owner ${s.owner}, which is not another piece`);
      else if (!ownerWrites(s.owner - 1, s.entry))
        problems.push(`piece ${i + 1} shares ${s.entry} with piece ${s.owner}, which does not write it`);
    }
  }
  // A mark on an entry covers the files that entry covers: a shared glob shares what it overlaps.
  const sharedWith = (i: number, entry: string, owner: number): boolean =>
    (pieces[i]?.shared ?? []).some(
      (s) => s.owner === owner + 1 && (s.entry === entry || matchesEntry(card, s.entry, entry)),
    );
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const both = new Set<string>();
      for (const entry of pieces[i]?.writeScope ?? []) {
        if (HAS_PLACEHOLDER.test(entry)) continue;
        if (covers[j]?.(entry) && !sharedWith(i, entry, j) && !sharedWith(j, entry, i)) both.add(entry);
      }
      for (const entry of pieces[j]?.writeScope ?? []) {
        if (HAS_PLACEHOLDER.test(entry)) continue;
        if (covers[i]?.(entry) && !sharedWith(j, entry, i) && !sharedWith(i, entry, j)) both.add(entry);
      }
      for (const entry of both)
        problems.push(
          `pieces ${i + 1} and ${j + 1} both write ${entry}: give each file to one piece, or mark it shared with its owner in the other ("shared": [{"entry": "${entry}", "owner": ${i + 1}}])`,
        );
    }
  }
  return problems;
}

/**
 * The pieces with the files the card's branch already changed given to the first piece, which keeps the branch
 * (boros#1299): each missing one is added to its write scope, an equal entry leaves the later pieces, and a later
 * piece's glob that still covers one shares it with the first piece. Only files the card could write count.
 */
export function inheritBranch(
  card: Card,
  pieces: ReplanPiece[],
  branchFiles: readonly string[],
): ReplanPiece[] {
  const inScope = withinScope(card);
  const files = [...new Set(branchFiles)].filter((f) => inScope(f));
  const [first, ...rest] = pieces;
  if (!first || files.length === 0) return pieces;
  const firstCovers = withinScope({ ...card, writeScope: first.writeScope });
  const head: ReplanPiece = {
    ...first,
    writeScope: [...first.writeScope, ...files.filter((f) => !firstCovers(f))],
  };
  const later = rest.map((p): ReplanPiece => {
    const writeScope = p.writeScope.filter((e) => !files.includes(e));
    const covers = withinScope({ ...card, writeScope });
    const shared = [
      ...(p.shared ?? []).filter((s) => writeScope.includes(s.entry)),
      ...writeScope
        .filter((e) => files.some((f) => covers(f) && (e === f || matchesEntry(card, e, f))))
        .filter((e) => !(p.shared ?? []).some((s) => s.entry === e))
        .map((entry) => ({ entry, owner: 1 })),
    ];
    return { ...p, writeScope, ...(shared.length > 0 || p.shared ? { shared } : {}) };
  });
  return [head, ...later];
}

/** Whether one scope entry covers a file. */
function matchesEntry(card: Card, entry: string, file: string): boolean {
  const e = parseScope(entry, card.repo);
  const f = parseScope(file, card.repo);
  return e.repo === f.repo && picomatch(e.glob, { dot: true })(f.glob);
}

/**
 * The files a card's recorded branch changed since it left the default branch (boros#1299), in its repository; empty
 * when it has no branch. A branch that cannot be read is warned about and counts as none.
 */
export async function branchWork(
  db: Pick<Db, "kvGet">,
  project: Project,
  card: Card,
  warn: (message: string) => void,
): Promise<string[]> {
  const branch = recordedBranch(db, project.slug, card.id);
  const repo = project.repos.find((r) => r.name === card.repo);
  if (!branch || !repo) return [];
  try {
    const git = new Git(repo.path);
    const { ref } = await findCardBranch(git, branch);
    if (!ref) return [];
    const main = await git.defaultBranch();
    const remote = await git.tryRun("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${main}`);
    const fork = await git.run("merge-base", ref, remote.ok ? `origin/${main}` : main);
    const out = await git.run("diff", "--name-only", "--no-renames", fork, ref);
    return out ? out.split("\n").filter((f) => f !== "") : [];
  } catch (e) {
    warn(
      `the work on ${card.id}'s branch ${branch} could not be read before its split, so it splits as a card without work: ${e instanceof Error ? e.message : String(e)}`,
    );
    return [];
  }
}

/** The branch a card's runs recorded (its retry's, else its last run's), or null. */
function recordedBranch(db: Pick<Db, "kvGet">, project: string, card: string): string | null {
  const retry = db.kvGet(`retry:${project}/${card}`);
  if (retry) {
    try {
      const parsed = z.object({ branch: z.string().optional() }).safeParse(JSON.parse(retry));
      if (parsed.success && parsed.data.branch) return parsed.data.branch;
    } catch {
      // The heart wrote it: an unreadable retry falls back to the run's branch below.
    }
  }
  return db.kvGet(`branch:${project}/${card}`) || null;
}

/** Whether the card could write a scope entry: a glob only when its scope holds it, a path when its scope covers it. */
function withinScope(card: Pick<Card, "repo" | "writeScope">): (entry: string) => boolean {
  const covers = card.writeScope
    .map((w) => parseScope(w, card.repo))
    .map((s) => ({ repo: s.repo, match: picomatch(s.glob, { dot: true }) }));
  return (entry) => {
    const { repo, glob } = parseScope(entry, card.repo);
    return isGlob(glob)
      ? card.writeScope.includes(entry)
      : covers.some((c) => c.repo === repo && c.match(glob));
  };
}

/**
 * A piece's write scope with what its entries imply (FIX-229) appended, kept within the split card's scope: an implied
 * entry naming the piece's own id (its changelog fragment) is in scope when the card's scope holds the card's own.
 */
export function withPieceImplied(
  card: Card,
  piece: ReplanPiece,
  id: string,
  implied?: PieceImplied,
): string[] {
  if (!implied) return piece.writeScope;
  const added = implied
    .add({ id, repo: card.repo, writeScope: piece.writeScope })
    .slice(piece.writeScope.length);
  const inScope = withinScope(card);
  const own = new RegExp(
    `(?<![\\w-])${fileSafeCardRef(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`,
    "g",
  );
  const asCard = (entry: string): string => entry.replace(own, fileSafeCardRef(card.id));
  return [...piece.writeScope, ...added.filter((e) => inScope(e) || inScope(asCard(e)))];
}

function prompt(
  card: Card,
  cap: number,
  reason: string,
  kept: readonly string[],
  maxPieces?: number,
): string {
  return [
    `Split ${card.id} into cards whose write scopes hold at most ${cap} entries each. Why: ${reason}`,
    ...(maxPieces !== undefined
      ? [`Give at most ${maxPieces} pieces: no more cards may be created now.`]
      : []),
    "",
    cardFacts(card),
    "",
    ...(kept.length > 0
      ? [
          `${card.id}'s branch already changes these files: ${kept.join(", ")}. The first piece keeps that branch and its work: put every one of them in the first piece's write scope, and give the later pieces only what is still to do.`,
          "",
        ]
      : []),
    'Give each file to one piece. A file two pieces must both write is listed in both and marked shared, with the piece that owns it, in the other: "shared": [{"entry": "<path>", "owner": <n>}].',
    "",
    `Finish with the boros-replan block: {"pieces": [{"title", "description", "acceptance", "writeScope"}, …]}, in the order they must run.`,
    `Name a piece by \`${pieceArea(card)}-?<n>\` (n its place in the list, from 1) anywhere in a piece, write scope included: boros replaces it with that piece's id.`,
  ].join("\n");
}

/** Ask a planning session for the pieces; null when it gives none that hold. */
async function askPieces(
  d: ReplanDeps,
  project: Project,
  card: Card,
  cap: number,
  reason: string,
  kept: readonly string[],
): Promise<{ pieces: ReplanPiece[] } | { reason: string; unsplittable?: true }> {
  const repo = project.repos.find((r) => r.name === card.repo) ?? project.repos[0];
  if (!repo) return { reason: `${project.slug} has no repository` };
  const session = d.sessions.start({
    project: project.slug,
    kind: "judge",
    role: "planning",
    risk: card.risk,
    title: `Replan ${card.id}`,
    cardId: card.id,
    cwd: repo.path,
    level: "investigator",
    instructions: d.protocol(),
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
  });
  try {
    let message = prompt(card, cap, reason, kept, d.maxPieces);
    let why = "the session gave no boros-replan block";
    for (let attempt = 0; attempt < 2; attempt++) {
      const turn = await d.sessions.send(session.id, message, "heart");
      if (turn.isError || turn.quota)
        return { reason: `the replan session failed: ${turn.text.slice(0, 200)}` };
      if (OnePiece.safeParse(lastReplanBlock(turn.text)).success)
        return {
          reason: "the replan session found no smaller split: the card is one piece",
          unsplittable: true,
        };
      const parsed = ReplanAnswer.safeParse(lastReplanBlock(turn.text));
      if (parsed.success) {
        // The first piece keeps the branch, so it owns what the branch already changed (boros#1299).
        const pieces = inheritBranch(card, parsed.data.pieces, kept);
        const problem =
          d.maxPieces !== undefined && pieces.length > d.maxPieces
            ? `the split has ${pieces.length} pieces, and at most ${d.maxPieces} may be made now`
            : checkPieces(card, pieces, cap, d.implied, kept);
        if (!problem) return { pieces };
        why = problem;
      } else if (lastReplanBlock(turn.text) !== null)
        why = `the boros-replan block is not valid: ${parsed.error.message.slice(0, 300)}`;
      message = `The split cannot be saved: ${why}. Answer again with a corrected boros-replan block.`;
    }
    return { reason: why };
  } finally {
    d.sessions.end(session.id);
  }
}

/**
 * The area of a split card's new pieces (`AREA` of their `AREA-?` placeholders): the card's own when its id is an old
 * `AREA-N`, else its alias's, else its type's. A card named by its issue (`repo#12`, ADR 0035) has no area in its id.
 */
export function pieceArea(card: Pick<Card, "id" | "alias" | "type">): string {
  const legacy = [card.id, card.alias].find((id) => id !== undefined && LEGACY_CARD_ID.test(id));
  return legacy ? legacy.slice(0, legacy.indexOf("-")) : card.type.toUpperCase();
}

/**
 * Split `card` into chained cards under `cap` (HEART-114). The card's issue keeps the first piece (its id, its
 * dependencies and what it consumes); each next piece is a new card depending on the one before; the last one
 * produces what the card produced, and the cards that depended on the card depend on it instead. So the pieces start
 * in order and nothing that waited for the card starts before all of them are done. Every change is posted and
 * audited, a piece created before a later step failed included. Never throws for a split the session could not give:
 * resolves `ok: false` with why.
 */
export async function replanCard(
  d: ReplanDeps,
  project: Project,
  card: Card,
  cap: number,
  reason: string,
): Promise<ReplanResult> {
  // A card whose branch already holds work splits around it (boros#1299); one without a branch splits as before.
  const onBranch = d.branchFiles
    ? await d.branchFiles(project, card)
    : await branchWork(d.db, project, card, d.warn);
  const inScope = withinScope(card);
  const keptFiles = [...new Set(onBranch)].filter((f) => inScope(f));
  const asked = await askPieces(d, project, card, cap, reason, keptFiles);
  if ("reason" in asked)
    return asked.unsplittable
      ? { ok: false, reason: asked.reason, unsplittable: true }
      : { ok: false, reason: asked.reason };
  const [first, ...rest] = asked.pieces;
  if (!first) return { ok: false, reason: "no piece" };
  const all = await d.backend.listCards(project);
  // The session was slow: a card the user parked long-term meanwhile is not split into Ready pieces (ADR 0109).
  const latest = all.find((c) => c.id === card.id);
  if (latest && isLongTerm(latest) && !isLongTerm(card))
    return {
      ok: false,
      reason: `${card.id} was moved to the long-term backlog while it was being split: only the user brings it back`,
    };
  // One creation time for every piece: they are admitted, and counted, together.
  const at = d.now();
  const refused = d.admit?.(rest.length, at) ?? null;
  if (refused) return { ok: false, reason: refused };
  const area = pieceArea(card);
  const ids = d.cardIds.assign(
    project.slug,
    all.map((c) => c.id),
    rest.map(() => `${area}-?`),
  );
  const pieceIds = [card.id, ...rest.map((_, i) => ids[i] ?? `${area}-?`)];
  const named = (p: ReplanPiece, i: number): ReplanPiece => withPieceIds(p, pieceIds, i);
  const pieces: Card[] = [];
  const created: Card[] = [];
  // Every piece created has its undo entry, also when a later step fails: once each.
  let audited = false;
  const auditCreated = (): void => {
    if (audited) return;
    audited = true;
    for (const c of created)
      d.audit(project.slug, c.id, "create_cards", `${c.id} (piece of ${card.id}): ${c.title}`, null);
  };
  const madeBefore = (): string =>
    created.length > 0 ? ` Created before the failure: ${created.map((c) => c.id).join(", ")}.` : "";
  const parked = d.keepParked === true && card.status === "backlog";
  try {
    let previous = card.id;
    for (const [i, raw] of rest.entries()) {
      const p = named(raw, i + 1);
      const id = pieceIds[i + 1] ?? `${area}-?`;
      const last = i === rest.length - 1;
      const draft = Card.parse({
        ...card,
        id,
        title: p.title,
        description: p.description,
        acceptance: p.acceptance,
        writeScope: withPieceImplied(card, p, id, d.implied),
        status: parked ? "backlog" : "ready",
        dependsOn: [previous],
        consumes: [],
        produces: last ? card.produces : [],
        issue: undefined,
        backlog: parked ? card.backlog : undefined,
        createdAt: at.toISOString(),
      });
      const saved = await d.backend.createCard(project, { ...draft, risk: d.risk(draft, project.slug) });
      created.push(saved);
      d.cached(project, saved);
      previous = saved.id;
    }
  } catch (e) {
    d.cardIds.release(
      project.slug,
      ids.filter((id) => !created.some((c) => c.id === id)),
    );
    auditCreated();
    throw new Error(`replanning ${card.id}: ${e instanceof Error ? e.message : String(e)}.${madeBefore()}`, {
      cause: e,
    });
  }
  const lastId = created.at(-1)?.id ?? card.id;
  const kept = named(first, 0);
  const head = Card.parse({
    ...card,
    title: kept.title,
    description: kept.description ?? card.description,
    acceptance: kept.acceptance,
    writeScope: withPieceImplied(card, kept, card.id, d.implied),
    produces: [],
  });
  try {
    await d.backend.updateCard(project, head);
  } catch (e) {
    // The remainder exists while the card still holds all of its work: say so, with an undo for each piece.
    auditCreated();
    throw new Error(
      `replanning ${card.id}: it could not be narrowed: ${e instanceof Error ? e.message : String(e)}.${madeBefore()}`,
      { cause: e },
    );
  }
  d.cached(project, head);
  pieces.push(head, ...created);
  const shared = new Map<string, Array<{ entry: string; owner: string }>>();
  for (const [i, raw] of asked.pieces.entries()) {
    const marks = named(raw, i).shared ?? [];
    const id = pieces[i]?.id;
    if (id && marks.length > 0)
      shared.set(
        id,
        marks.map((m) => ({ entry: m.entry, owner: pieces[m.owner - 1]?.id ?? `piece ${m.owner}` })),
      );
  }
  saveSplit(d.db, project.slug, card.id, pieces, { kept: keptFiles, shared });
  const list = pieces
    .map((p, i) => `${i + 1}. ${p.id}: ${p.title} (${p.writeScope.length} entries)`)
    .join("\n");
  d.audit(
    project.slug,
    card.id,
    "update_card",
    `Replanned ${card.id} into ${pieces.map((p) => p.id).join(", ")}: ${reason}`,
    card,
  );
  auditCreated();
  await d.backend
    .comment(
      project,
      head,
      `### Replanned into ${pieces.length} cards\n\n${reason}\n\n${list}\n\nThey run in this order.`,
    )
    .catch((e: unknown) =>
      d.warn(
        `a replan note on ${card.id} could not be posted: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  for (const c of created)
    await d.backend
      .comment(project, c, `### Piece of ${card.id}\n\n${list}`)
      .catch((e: unknown) =>
        d.warn(
          `a replan note on ${card.id} could not be posted: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );

  // What waited for the card now waits for its last piece.
  const dependents: string[] = [];
  for (const other of all) {
    if (other.id === card.id || other.status === "done" || other.status === "cancelled") continue;
    if (!other.dependsOn.includes(card.id)) continue;
    if (d.moves && !d.moves(other)) continue;
    const moved = Card.parse({
      ...other,
      dependsOn: [...new Set(other.dependsOn.map((x) => (x === card.id ? lastId : x)))],
    });
    await d.backend.updateCard(project, moved);
    d.cached(project, moved);
    d.audit(
      project.slug,
      other.id,
      "update_card",
      `${other.id} now depends on ${lastId}, the last piece of ${card.id}`,
      other,
    );
    await d.backend
      .comment(
        project,
        moved,
        `### Dependency moved\n\n${card.id} was split; this card now depends on its last piece, ${lastId}.`,
      )
      .catch((e: unknown) =>
        d.warn(
          `a replan note on ${card.id} could not be posted: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    dependents.push(other.id);
  }
  return { ok: true, pieces, dependents };
}

/** A placeholder in a piece (`FIX-?2`, or `FIX-?` for the piece itself), with what follows its `?`. */
const PIECE_PLACEHOLDER = /(?<![\w-])[A-Z][A-Z0-9]*-\?([A-Za-z0-9]*)/g;
/** The same, without the global flag's state: whether an entry holds a placeholder. */
const HAS_PLACEHOLDER = new RegExp(PIECE_PLACEHOLDER.source);

/**
 * A piece with its placeholders replaced everywhere, write scope included (FIX-258): `AREA-?n` names the n-th piece
 * (from 1), a bare `AREA-?` the piece itself. `ids` are the pieces' ids in order; in the write scope an id is written
 * as a file may name it (`boros-12` for `boros#12`). A placeholder that names no piece stays as written.
 */
export function withPieceIds(piece: ReplanPiece, ids: readonly string[], index: number): ReplanPiece {
  const idOf = (suffix: string): string | undefined =>
    suffix === "" ? ids[index] : /^\d+$/.test(suffix) ? ids[Number(suffix) - 1] : undefined;
  const prose = (text: string): string => text.replace(PIECE_PLACEHOLDER, (p, s: string) => idOf(s) ?? p);
  const path = (entry: string): string =>
    entry.replace(PIECE_PLACEHOLDER, (p, s: string) => {
      const id = idOf(s);
      return id === undefined ? p : fileSafeCardRef(id);
    });
  return {
    ...piece,
    title: prose(piece.title),
    ...(piece.description !== undefined && { description: prose(piece.description) }),
    acceptance: piece.acceptance.map(prose),
    writeScope: piece.writeScope.map(path),
    ...(piece.shared !== undefined && {
      shared: piece.shared.map((m) => ({ ...m, entry: path(m.entry) })),
    }),
  };
}
