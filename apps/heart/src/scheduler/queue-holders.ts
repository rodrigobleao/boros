import type { Card } from "@boros/shared";
import { type ConcurrencyRules, region, STRICT_RULES, scopesMeet, within } from "./concurrency";
import type { Scope } from "./scope";
import { type BatchPlan, type SchedulingInput, scopesOf } from "./select";

/** Files listed by default: the ones the most cards wait on. */
export const TOP_HELD_FILES = 5;

/** A file Ready cards wait on, the cards waiting for it and the cards holding it. */
export interface HeldFile {
  glob: string;
  /** The cards whose end (running) or start (an aged card ahead) frees it, as the plan decided. */
  holders: string[];
  /** The Ready cards that wait for it, in the plan's order. */
  waiting: string[];
}

/** What a project's queue looks like now: the agent slots it uses and the files Ready cards wait on. */
export interface QueuePicture {
  /** Slots this project's running cards use. */
  used: number;
  /** Slots every project's running cards use. */
  active: number;
  /** scheduler.maxAgents. */
  maxAgents: number;
  /** The files holding the queue, most waited on first (at most TOP_HELD_FILES). */
  files: HeldFile[];
  /** How many more files hold cards beyond those listed. */
  more: number;
  /** While the error budget burns (boros#1399): features that yielded to fixes and ran under the limit, since when. */
  budget?: QueueBudget;
}

/** What features did under the burned error budget (boros#1399), as the queue picture shows it. */
export interface QueueBudget {
  yielded: number;
  ran: number;
  /** slo.burnFeatureSlots. */
  limit: number;
  /** When the burn was first seen to hold a feature; null before. */
  since: string | null;
}

/**
 * The files holding a project's queue, from a planBatch decision: each waiting card's holders are the plan's own
 * `blockedBy` (never recomputed from the overlap rules), and the file is where the card's scope meets that holder's
 * (its lease, or its write scope when it is an aged card ahead), or the reservation's region. Most waited on first.
 */
export function heldFiles(plan: BatchPlan, input: SchedulingInput): HeldFile[] {
  const rules = input.rules ?? STRICT_RULES;
  const cards = new Map(input.cards.map((c) => [c.id, c]));
  const leased = new Map(input.leased.map((h) => [h.id, h.scopes]));
  const byGlob = new Map<string, { holders: Set<string>; waiting: Set<string> }>();
  const add = (glob: string, holder: string, card: string) => {
    const entry = byGlob.get(glob) ?? { holders: new Set<string>(), waiting: new Set<string>() };
    entry.holders.add(holder);
    entry.waiting.add(card);
    byGlob.set(glob, entry);
  };
  for (const [id, holders] of plan.blockedBy) {
    const card = cards.get(id);
    if (!card) continue;
    const reservation = plan.reserved.get(id);
    for (const holder of holders) {
      const theirs =
        reservation && reservation.by === holder
          ? [reservation.region]
          : (leased.get(holder) ?? scopesOfId(cards, holder));
      add(sharedGlob(card, theirs, rules) ?? card.writeScope.join(", "), holder, id);
    }
  }
  return [...byGlob]
    .map(([glob, e]) => ({ glob, holders: [...e.holders].sort(), waiting: [...e.waiting] }))
    .sort((a, b) => b.waiting.length - a.waiting.length || a.glob.localeCompare(b.glob));
}

/** A project's queue picture from a plan and the slot counts. */
export function queuePicture(
  plan: BatchPlan,
  input: SchedulingInput,
  slots: { used: number; active: number; maxAgents: number; budget?: QueueBudget },
  top = TOP_HELD_FILES,
): QueuePicture {
  const files = heldFiles(plan, input);
  return { ...slots, files: files.slice(0, top), more: Math.max(0, files.length - top) };
}

/** The picture as lines, shared by the status file, rattle and inspect_scheduler. */
export function queuePictureLines(p: QueuePicture): string[] {
  const lines = [
    `- slots: ${p.used} used by this project, ${p.active} in all, of scheduler.maxAgents ${p.maxAgents}`,
  ];
  if (p.budget)
    lines.push(
      `- error budget burned, features yield to fixes: ${p.budget.yielded} yielded to fixes, ${p.budget.ran} ran under the limit of ${p.budget.limit} (slo.burnFeatureSlots)${p.budget.since ? ` since ${p.budget.since}` : ""}`,
    );
  if (p.files.length === 0) return lines;
  lines.push(`- files holding the queue${p.more > 0 ? ` (${p.more} more)` : ""}:`);
  for (const f of p.files)
    lines.push(`  - ${f.glob}: held by ${f.holders.join(", ")}; waiting: ${f.waiting.join(", ")}`);
  return lines;
}

function scopesOfId(cards: Map<string, Card>, id: string): Scope[] {
  const card = cards.get(id);
  return card ? scopesOf(card) : [];
}

/** Where a card's scope meets another's, outside the files a merge always resolves; null when they do not meet. */
function sharedGlob(card: Card, theirs: Scope[], rules: ConcurrencyRules): string | null {
  for (const s of scopesOf(card))
    for (const t of theirs) {
      if (!scopesMeet(s, t, rules)) continue;
      const shared = region(s, t);
      if (!within(shared, rules.mergeable)) return shared.glob;
    }
  return null;
}
