/** A card in the merge queue, as its order sees it. */
export interface QueuedCard {
  card: string;
  /** The repository its pull request is in: only cards of one repository are tested together. */
  repo: string;
  /** Its place in join order: lower joined earlier. Kept across restarts. */
  seq: number;
  /** A priorityCritical card, of any type, jumps the queue (and is tested alone; ADR 0052). */
  critical: boolean;
  /** A fix card: among critical cards, critical fixes go first. */
  fix?: boolean;
  /** Cards it depends on. Only those still in the queue order it. */
  dependsOn: string[];
  /** Files its branch changes against the default branch. */
  files: string[];
  /** Lines its branch changes: among cards changing the same files, the smaller merges first. */
  diffSize: number;
  /** Tested alone: its own CI must pass (a fix of a red pull request), never only a combined run. */
  solo?: boolean;
}

/** At most this many cards are tested together. */
export const MAX_BATCH = 8;

function overlaps(a: QueuedCard, b: QueuedCard): boolean {
  if (a.repo !== b.repo) return false;
  const files = new Set(a.files);
  return b.files.some((f) => files.has(f));
}

/** Whether `a` merges before `b` among cards changing the same files: the smaller diff, then join order. */
function smaller(a: QueuedCard, b: QueuedCard): boolean {
  return a.diffSize < b.diffSize || (a.diffSize === b.diffSize && a.seq < b.seq);
}

/** How far ahead a card goes (ADR 0052): critical fixes, then other critical cards, then the rest. */
export function urgency(c: Pick<QueuedCard, "critical" | "fix">): number {
  if (!c.critical) return 0;
  return c.fix ? 2 : 1;
}

/** Join order with the most urgent cards first: what goes first when nothing else decides. */
export function byPriority(a: QueuedCard, b: QueuedCard): number {
  return urgency(b) - urgency(a) || a.seq - b.seq;
}

/**
 * The next card among `candidates`: the first by priority, unless a card changing the same files has a smaller diff,
 * which then goes first (cards with overlapping files are serialised, smaller diff first). A critical card never
 * yields its place to a less urgent one.
 */
function next<T extends QueuedCard>(candidates: T[]): T | undefined {
  const first = [...candidates].sort(byPriority)[0];
  if (!first) return undefined;
  const rivals = candidates.filter(
    (c) => c === first || (overlaps(c, first) && urgency(c) === urgency(first)),
  );
  return rivals.sort((a, b) => a.diffSize - b.diffSize || a.seq - b.seq)[0];
}

/**
 * The merge queue's order, as batches: the cards of one batch are tested together on top of the default branch and
 * the batches ahead, then merge one after the other in the batch's order.
 *
 * - A card comes after the queued cards it depends on.
 * - priorityCritical cards come first, critical fixes before other critical cards, and each is tested alone.
 * - Cards changing the same files never share a batch: they merge one after the other, the smaller diff first.
 * - Cards of one repository changing disjoint files are tested together.
 * - Otherwise, join order.
 */
export function planQueue<T extends QueuedCard>(cards: readonly T[]): T[][] {
  const left = new Map(cards.map((c) => [c.card, c]));
  const placed = new Set<string>();
  /** Its dependencies still queued are all placed (or in `batch`, ahead of it). */
  const free = (c: T, batch: Set<string>) =>
    c.dependsOn.every((d) => !left.has(d) || placed.has(d) || batch.has(d));
  const batches: T[][] = [];
  while (left.size > 0) {
    const none = new Set<string>();
    const open = [...left.values()].filter((c) => free(c, none));
    // A dependency cycle: join order decides, so the queue never stalls.
    const head = next(open.length > 0 ? open : [...left.values()]);
    if (!head) break;
    const batch = [head];
    const ids = new Set([head.card]);
    left.delete(head.card);
    if (!head.critical && !head.solo) {
      while (batch.length < MAX_BATCH) {
        const rest = [...left.values()];
        const fits = rest.filter(
          (c) =>
            !c.critical &&
            !c.solo &&
            c.repo === head.repo &&
            free(c, ids) &&
            batch.every((b) => !overlaps(b, c)) &&
            // A smaller change to the same files is still queued: it merges first, this one after it.
            !rest.some((r) => r !== c && overlaps(r, c) && smaller(r, c)),
        );
        const more = fits.sort(byPriority)[0];
        if (!more) break;
        batch.push(more);
        ids.add(more.card);
        left.delete(more.card);
      }
    }
    for (const c of batch) placed.add(c.card);
    batches.push(batch);
  }
  return batches;
}
