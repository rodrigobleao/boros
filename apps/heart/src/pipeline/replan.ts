import { Acceptance, Card, type ImpliedScopeRule, type Project, WriteScope } from "@boros/shared";
import picomatch from "picomatch";
import { z } from "zod";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { cardFacts } from "../judge/judge";
import {
  explicitEntries,
  type ImpliedContext,
  impliedEntries,
  resolveScopeIds,
} from "../scheduler/implied-scope";
import { parseScope } from "../scheduler/scope";
import { overCap } from "../scheduler/scope-cap";
import { isGlob } from "../scheduler/scope-refresh";
import type { SessionManager } from "../sessions/manager";
import { resolveCardRefs } from "../sessions/protocol";
import { scopeMatcher } from "./write-request";

/**
 * Replan (HEART-114, brain/protocols/replan.md): the one routine that splits a Ready card into smaller cards. A
 * planning session reads the card and answers with its pieces; the heart checks them and saves them. The scheduler
 * calls it for a card above scheduler.scopeCap before it starts; any other caller (the autopilot's escalation ladder,
 * nightly grooming) calls this same function through the heart's `replan` hook, never a copy of it.
 */

/** One piece of a split card, as the session gives it. */
export const ReplanPiece = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4_000).optional(),
  acceptance: Acceptance,
  writeScope: WriteScope,
});
export type ReplanPiece = z.infer<typeof ReplanPiece>;

export const ReplanAnswer = z.object({ pieces: z.array(ReplanPiece).min(2).max(10) });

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
   * The implied-scope rules (FIX-229) and what they read for a card: each piece's scope gains the files every card
   * of its kind needs, which neither count toward the cap nor need the split card's scope. None without it.
   */
  implied?: Implied;
}

/** The implied-scope rules a replan applies, and their context for one card. */
export interface Implied {
  rules: readonly ImpliedScopeRule[];
  context: (card: Pick<Card, "id" | "repo">) => ImpliedContext;
}

/** The placeholder a piece goes by before it has its id: `AREA-?1` for the first piece (the card itself), and on. */
export function piecePlaceholder(card: string, index: number): string {
  return `${card.slice(0, card.indexOf("-"))}-?${index + 1}`;
}

/**
 * The pieces of the same split as a card (FIX-222), kept under its id: a card split after an earlier run keeps that
 * run's work on its branch, files its sibling pieces now own included, and its next fang must leave those alone.
 */
export const SplitRecord = z.object({
  /** The card that was split (its id stays with the first piece). */
  from: z.string(),
  siblings: z.array(z.object({ id: z.string(), writeScope: z.array(z.string()) })),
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
function saveSplit(db: Pick<Db, "kvGet" | "kvSet">, project: string, from: string, pieces: Card[]): void {
  for (const piece of pieces) {
    const earlier = readSplit(db, project, piece.id)?.siblings ?? [];
    const now = pieces.filter((p) => p.id !== piece.id).map((p) => ({ id: p.id, writeScope: p.writeScope }));
    const siblings = [...earlier.filter((e) => !now.some((n) => n.id === e.id) && e.id !== piece.id), ...now];
    db.kvSet(splitKey(project, piece.id), JSON.stringify({ from, siblings } satisfies SplitRecord));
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

/** The fang brief's section on a split card's sibling pieces: who owns which files, and to leave them alone. */
export function splitBrief(split: SplitRecord, cardId: string): string {
  if (split.siblings.length === 0) return "";
  return [
    "## Sibling pieces of this card's split",
    `${split.from} was split into smaller cards (replan); ${cardId} is one piece. These files moved to its sibling pieces, which implement them in their own runs:`,
    ...split.siblings.map((s) => `- ${s.id}: ${s.writeScope.join(", ")}`),
    "Leave those files alone. If your branch already changed them (an earlier run did the whole card), restore them to the merge base's version, `git checkout $(git merge-base HEAD <default branch>) -- <file>` (or delete a file the merge base lacks), rather than finishing their work here. boros restores them by itself otherwise.",
  ].join("\n");
}

export type ReplanResult = { ok: true; pieces: Card[]; dependents: string[] } | { ok: false; reason: string };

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
 * (a glob only when the card had it, a path only when the card's scope covers it).
 */
export function checkPieces(
  card: Card,
  pieces: ReplanPiece[],
  cap: number,
  implied?: Implied,
): string | null {
  const covers = card.writeScope
    .map((w) => parseScope(w, card.repo))
    .map((s) => ({ repo: s.repo, match: picomatch(s.glob, { dot: true }) }));
  const problems: string[] = [];
  for (const [i, p] of pieces.entries()) {
    // A piece's implied entries never count toward the cap (FIX-229), but every entry it lists stays within the
    // card's scope, besides the files named by its own placeholder (its changelog fragment).
    const placeholder = piecePlaceholder(card.id, i);
    const own = implied
      ? explicitEntries(p.writeScope, implied.rules, implied.context({ id: placeholder, repo: card.repo }))
      : p.writeScope;
    if (overCap(own, cap))
      problems.push(`piece ${i + 1} has ${new Set(own).size} write scope entries, above ${cap}`);
    for (const entry of p.writeScope) {
      if (!own.includes(entry) && entry.includes(placeholder)) continue;
      const { repo, glob } = parseScope(entry, card.repo);
      const ok = isGlob(glob)
        ? card.writeScope.includes(entry)
        : covers.some((c) => c.repo === repo && c.match(glob));
      if (!ok) problems.push(`piece ${i + 1} writes ${entry}, outside ${card.id}'s write scope`);
    }
  }
  return problems.length > 0 ? problems.join("; ") : null;
}

function prompt(card: Card, cap: number, reason: string): string {
  return [
    `Split ${card.id} into cards whose write scopes hold at most ${cap} entries each. Why: ${reason}`,
    "",
    cardFacts(card),
    "",
    `Finish with the boros-replan block: {"pieces": [{"title", "description", "acceptance", "writeScope"}, …]}, in the order they must run. Name a piece, in any field, by its placeholder: ${piecePlaceholder(card.id, 0)} for the first, ${piecePlaceholder(card.id, 1)} for the second, and on. boros adds the files every card of a kind needs (its changelog fragment, sibling tests, the migrations registry, wiring) to each piece's write scope itself.`,
  ].join("\n");
}

/** Ask a planning session for the pieces; null when it gives none that hold. */
async function askPieces(
  d: ReplanDeps,
  project: Project,
  card: Card,
  cap: number,
  reason: string,
): Promise<{ pieces: ReplanPiece[] } | { reason: string }> {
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
    let message = prompt(card, cap, reason);
    let why = "the session gave no boros-replan block";
    for (let attempt = 0; attempt < 2; attempt++) {
      const turn = await d.sessions.send(session.id, message, "heart");
      if (turn.isError || turn.quota)
        return { reason: `the replan session failed: ${turn.text.slice(0, 200)}` };
      const parsed = ReplanAnswer.safeParse(lastReplanBlock(turn.text));
      if (parsed.success) {
        const problem = checkPieces(card, parsed.data.pieces, cap, d.implied);
        if (!problem) return { pieces: parsed.data.pieces };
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
 * Split `card` into chained cards under `cap` (HEART-114). The card's issue keeps the first piece (its id, its
 * dependencies and what it consumes); each next piece is a new card depending on the one before; the last one
 * produces what the card produced, and the cards that depended on the card depend on it instead. So the pieces start
 * in order and nothing that waited for the card starts before all of them are done. Every change is posted and
 * audited. Never throws for a split the session could not give: resolves `ok: false` with why.
 */
export async function replanCard(
  d: ReplanDeps,
  project: Project,
  card: Card,
  cap: number,
  reason: string,
): Promise<ReplanResult> {
  const asked = await askPieces(d, project, card, cap, reason);
  if ("reason" in asked) return { ok: false, reason: asked.reason };
  const [first, ...rest] = asked.pieces;
  if (!first) return { ok: false, reason: "no piece" };
  const all = await d.backend.listCards(project);
  const area = card.id.slice(0, card.id.indexOf("-"));
  const ids = d.cardIds.assign(
    project.slug,
    all.map((c) => c.id),
    rest.map(() => `${area}-?`),
  );
  // Each piece's placeholders become the ids, everywhere in it; then its scope gains its implied files (FIX-229).
  const refs = new Map([
    [piecePlaceholder(card.id, 0), card.id],
    ...rest.map((_, i) => [piecePlaceholder(card.id, i + 1), ids[i] ?? `${area}-?`] as [string, string]),
  ]);
  // A piece writes only what the split card could, besides the files named by its own id (its changelog fragment).
  const cardCovers = card.writeScope
    .map((w) => parseScope(w, card.repo))
    .map((s) => ({ repo: s.repo, match: picomatch(s.glob, { dot: true }) }));
  const final = (p: ReplanPiece, id: string): ReplanPiece => {
    const resolved = resolveCardRefs(p, refs);
    const writeScope = resolveScopeIds(resolved.writeScope, refs);
    if (!d.implied) return { ...resolved, writeScope };
    const added = impliedEntries(
      writeScope,
      d.implied.rules,
      d.implied.context({ id, repo: card.repo }),
    ).filter((entry) => {
      if (entry.includes(id)) return true;
      const { repo, glob } = parseScope(entry, card.repo);
      return card.writeScope.includes(entry) || cardCovers.some((c) => c.repo === repo && c.match(glob));
    });
    return { ...resolved, writeScope: [...writeScope, ...added] };
  };
  const pieces: Card[] = [];
  const created: Card[] = [];
  try {
    let previous = card.id;
    for (const [i, asked] of rest.entries()) {
      const id = ids[i] ?? `${area}-?`;
      const p = final(asked, id);
      const last = i === rest.length - 1;
      const draft = Card.parse({
        ...card,
        id,
        title: p.title,
        description: p.description,
        acceptance: p.acceptance,
        writeScope: p.writeScope,
        status: "ready",
        dependsOn: [previous],
        consumes: [],
        produces: last ? card.produces : [],
        issue: undefined,
        backlog: undefined,
        createdAt: d.now().toISOString(),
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
    const made =
      created.length > 0 ? ` Created before the failure: ${created.map((c) => c.id).join(", ")}.` : "";
    throw new Error(`replanning ${card.id}: ${e instanceof Error ? e.message : String(e)}.${made}`, {
      cause: e,
    });
  }
  const lastId = created.at(-1)?.id ?? card.id;
  const kept = final(first, card.id);
  const head = Card.parse({
    ...card,
    title: kept.title,
    description: kept.description ?? card.description,
    acceptance: kept.acceptance,
    writeScope: kept.writeScope,
    produces: [],
  });
  await d.backend.updateCard(project, head);
  d.cached(project, head);
  pieces.push(head, ...created);
  saveSplit(d.db, project.slug, card.id, pieces);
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
  for (const c of created)
    d.audit(project.slug, c.id, "create_cards", `${c.id} (piece of ${card.id}): ${c.title}`, null);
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
