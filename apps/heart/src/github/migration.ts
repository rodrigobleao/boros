import type { Card, Project } from "@boros/shared";
import { BOARD_FIELDS, type BoardFieldKey, boardValuesFor, cardToIssue } from "./cards";
import type { MigrationStore } from "./migration-store";
import type { Board, CardWrite, GitHubIssues, Milestone, RawIssue } from "./port";

/** Cards written by one batched request. */
export const BATCH_CARDS = 25;
/** Issues added to the board by one request. */
const BOARD_ADDS = 100;
/** Requests failing one after the other mean GitHub is not answering: the run stops and is retried later. */
const FAILED_REQUESTS = 3;
const FIRST_RETRY_MS = 60 * 1000;
const LAST_RETRY_MS = 60 * 60 * 1000;

/** A card and its issue as GitHub holds them now. */
export interface ListedCard {
  repo: string;
  issue: RawIssue;
  card: Card;
}

/** What the migration needs from the card store. */
export interface MigrationHost {
  gh: GitHubIssues;
  store: MigrationStore;
  now: () => number;
  /** The project's cards, read as the board lists them: board values first, boros labels where there is none. */
  list(project: Project, board: Board): Promise<Map<string, ListedCard>>;
  milestone(repo: string, title: string): Promise<Milestone>;
  /** Run `fn` while boros writes none of these cards. */
  locked<T>(project: Project, ids: string[], fn: () => Promise<T>): Promise<T>;
  /** Cards boros wrote since this was last cleared: what was listed before may be stale. */
  written(project: Project): Set<string>;
}

export interface MigrationResult {
  /** Cards moved, over every run of this migration. */
  moved: number;
  failed: Array<{ card: string; error: string }>;
}

/** When the next run is due after `rounds` runs in a row that left something to do. */
export function retryAt(now: number, rounds: number): string {
  return new Date(now + Math.min(FIRST_RETRY_MS * 2 ** rounds, LAST_RETRY_MS)).toISOString();
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** GitHub can hold a link its "blocked by" list leaves out: adding it again is refused, and it is there. */
export function alreadyLinked(message: string): boolean {
  return /already been taken/i.test(message);
}

interface Plan {
  writes: CardWrite[];
  /** The body still has to be rewritten, once the links it names are in place. */
  cleanup: boolean;
}

/**
 * One run of a project's migration off boros labels: every card not done yet gets its board values, milestone,
 * dependencies and closing reason, in batches of `BATCH_CARDS` per request. Nothing is removed before its native
 * replacement exists: a dependency leaves the body only after its link, and the labels are deleted by the caller once
 * every card is done. A card that fails is recorded and the others go on; the next run writes it on its own.
 */
export async function migrateCards(
  host: MigrationHost,
  project: Project,
  board: Board,
): Promise<MigrationResult> {
  const { store, gh } = host;
  const slug = project.slug;
  host.written(project).clear();
  let listed = await host.list(project, board);
  store.begin(slug, [...listed.keys()], new Date(host.now()).toISOString());
  const rows = store.cards(slug);
  const pending = rows.filter((r) => r.state === "pending").map((r) => r.card);
  const retries = rows.filter((r) => r.state === "failed").map((r) => r.card);

  const items = new Map<string, string>();
  const notAdded = new Map<string, string>();
  const addToBoard = async (ids: string[]) => {
    const missing = ids.flatMap((id) => {
      const at = listed.get(id);
      return at && !at.issue.boardItem ? [{ id, node: at.issue.nodeId }] : [];
    });
    for (const group of chunks(missing, BOARD_ADDS)) {
      const added = await gh
        .addManyToBoard(
          board.id,
          group.map((g) => g.node),
        )
        .catch((e: unknown) => group.map(() => ({ error: messageOf(e) })));
      group.forEach(({ id }, i) => {
        const result = added[i] ?? { error: "GitHub did not add the issue to the board" };
        if ("itemId" in result) items.set(id, result.itemId);
        else notAdded.set(id, result.error);
      });
    }
  };

  /** Cards whose links are in place and whose body is rewritten with the next request. */
  let cleanups: string[] = [];
  let failedRequests = 0;

  const plan = async (id: string, at: ListedCard, cleaning: boolean): Promise<Plan> => {
    const { card, issue, repo } = at;
    const deps = card.dependsOn.map((d) => ({ id: d, at: listed.get(d) }));
    const unresolved = deps.filter((d) => !d.at).map((d) => d.id);
    const body = cardToIssue(card, { kind: "native", unresolvedDeps: unresolved }).body;
    const bodyWrite: CardWrite[] =
      body === issue.body ? [] : [{ kind: "issue", issueId: issue.nodeId, body }];
    if (cleaning) return { writes: bodyWrite, cleanup: false };

    const itemId = issue.boardItem?.id ?? items.get(id);
    if (!itemId) throw new Error(notAdded.get(id) ?? "the issue is not on the board");
    const writes: CardWrite[] = [];
    const values = boardValuesFor(card);
    for (const key of Object.keys(values) as BoardFieldKey[]) {
      const field = board.fields.find((f) => f.name === BOARD_FIELDS[key].name);
      if (!field) throw new Error(`board ${board.title} has no field ${BOARD_FIELDS[key].name}`);
      const want = values[key];
      const has = issue.boardItem?.values[field.name] ?? null;
      if (want === has) continue;
      const option = want === null ? null : field.options.find((o) => o.name === want)?.id;
      if (option === undefined) throw new Error(`field ${field.name} has no option ${want}`);
      writes.push({ kind: "field", boardId: board.id, itemId, fieldId: field.id, optionId: option });
    }
    const links: CardWrite[] = [];
    for (const dep of deps) {
      const to = dep.at;
      if (!to || issue.blockedBy.some((b) => b.repo === to.repo && b.number === to.issue.number)) continue;
      links.push({
        kind: "blockedBy",
        repo,
        number: issue.number,
        issueId: issue.nodeId,
        blockerId: to.issue.nodeId,
        blockerDatabaseId: to.issue.databaseId,
      });
    }
    writes.push(...links);
    if (card.status === "cancelled" && issue.state === "closed" && issue.stateReason !== "not_planned")
      writes.push({ kind: "closedAs", issueId: issue.nodeId, reason: "not_planned" });
    const milestoneId =
      issue.milestone === card.version ? undefined : (await host.milestone(repo, card.version)).nodeId;
    // With links to add, the body keeps naming the dependencies until they are in place.
    const withBody = links.length === 0 && bodyWrite.length > 0;
    if (milestoneId !== undefined || withBody)
      writes.push({
        kind: "issue",
        issueId: issue.nodeId,
        ...(withBody ? { body } : {}),
        ...(milestoneId !== undefined ? { milestoneId } : {}),
      });
    return { writes, cleanup: links.length > 0 && bodyWrite.length > 0 };
  };

  /** One batched request: the bodies left from the last one, then these cards. */
  const send = async (ids: string[]) => {
    const cleaning = cleanups;
    cleanups = [];
    const all = [...cleaning, ...ids];
    await host.locked(project, all, async () => {
      const written = host.written(project);
      if (all.some((id) => written.has(id))) {
        written.clear();
        listed = await host.list(project, board);
      }
      const planned: Array<{ id: string; plan: Plan }> = [];
      for (const id of all) {
        const at = listed.get(id);
        if (!at) continue;
        try {
          planned.push({ id, plan: await plan(id, at, cleaning.includes(id)) });
        } catch (e) {
          store.failed(slug, id, messageOf(e));
        }
      }
      const writes = planned.flatMap((p) => p.plan.writes);
      let results: Array<string | null>;
      try {
        results = writes.length > 0 ? await gh.writeBatch(writes) : [];
        failedRequests = 0;
      } catch (e) {
        for (const p of planned) store.failed(slug, p.id, messageOf(e));
        failedRequests += 1;
        if (failedRequests >= FAILED_REQUESTS) throw e;
        return;
      }
      let next = 0;
      for (const p of planned) {
        const own = results.slice(next, next + p.plan.writes.length);
        next += p.plan.writes.length;
        const error = own.find((r, i) => {
          if (r === null) return false;
          return !(p.plan.writes[i]?.kind === "blockedBy" && alreadyLinked(r));
        });
        if (error) store.failed(slug, p.id, error);
        else if (p.plan.cleanup) cleanups.push(p.id);
        else store.done(slug, p.id);
      }
    });
  };

  await addToBoard(pending);
  for (const batch of chunks(pending, BATCH_CARDS)) await send(batch);
  if (cleanups.length > 0) await send([]);
  // A card that failed before goes alone, so one that breaks a whole request takes no other with it.
  for (const id of retries) {
    await addToBoard([id]);
    await send([id]);
    if (cleanups.length > 0) await send([]);
  }

  const after = store.cards(slug);
  return {
    moved: after.filter((r) => r.state === "done").length,
    failed: after.flatMap((r) =>
      r.state === "done" ? [] : [{ card: r.card, error: r.error ?? "not moved" }],
    ),
  };
}
