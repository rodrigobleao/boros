import type { Settings } from "@boros/shared";
import type { SweepItem } from "./ledger";

const DAY_MS = 24 * 60 * 60_000;

/**
 * An item's area (HEART-125): the folder of its file, two levels deep (`apps/heart`, `docs/adr`, `docs`), or `.` for a
 * file at the repository's root. One sweep card fixes items of one area, so its write scope stays narrow.
 */
export function areaOf(path: string): string {
  const folders = path.replace(/^\.\//, "").split("/").slice(0, -1);
  return folders.length === 0 ? "." : folders.slice(0, 2).join("/");
}

/** A sweep card to create: the areas it covers and the items it takes, oldest first. */
export interface DueSweep {
  /** Its first area (the one with the oldest item). */
  area: string;
  /** Every area it covers (ADR 0116): one card a day takes every area due. */
  areas: string[];
  items: SweepItem[];
  /** Why now: which trigger fired, per area. */
  why: string;
}

/** How many sweep cards a project may still get today, and which areas may share one card. */
export interface SweepUpkeep {
  /** Sweep cards the project got in the last day. */
  madeToday: number;
  /** The group an area belongs to (its repository): only areas of one group share a card. Absent: one group. */
  groupOf?: (area: string) => string;
}

/** An area that is due, with its items oldest first and why. */
interface DueArea {
  area: string;
  oldest: SweepItem;
  items: SweepItem[];
  why: string;
}

/**
 * Take items from each area in turn, each area's oldest first, until `limit`: every area keeps a place on the card.
 * Pure.
 */
function interleave(areas: DueArea[], limit: number): SweepItem[] {
  const taken: SweepItem[] = [];
  for (let i = 0; taken.length < limit; i++) {
    const row = areas.flatMap((a) => a.items.slice(i, i + 1));
    if (row.length === 0) break;
    taken.push(...row.slice(0, limit - taken.length));
  }
  return taken;
}

/**
 * The sweep cards due (HEART-125, ADR 0116): an area with `cardMinItems` open items, or whose oldest open item is
 * `cardMaxAgeDays` old, is due; never an area in `busy` (one of its sweep cards is open). A project gets at most
 * `cardsPerDay` sweep cards a day (`upkeep.madeToday` counts those of the last day), and one card covers every area
 * due of a group (a repository), taking items from each area in turn, at most `cardMaxItems` (or one per area when
 * more areas are due). Groups go oldest item first. `areaKey` names an item's area (its repository and folder).
 */
export function dueSweeps(
  open: SweepItem[],
  areaKey: (item: SweepItem) => string,
  busy: ReadonlySet<string>,
  settings: Settings["sweep"],
  now: Date,
  upkeep: SweepUpkeep = { madeToday: 0 },
): DueSweep[] {
  const byArea = new Map<string, SweepItem[]>();
  for (const item of open) {
    const area = areaKey(item);
    byArea.set(area, [...(byArea.get(area) ?? []), item]);
  }
  const dueAreas: DueArea[] = [];
  for (const [area, items] of byArea) {
    if (busy.has(area)) continue;
    const sorted = [...items].sort(byAge);
    const oldest = sorted[0];
    if (!oldest) continue;
    const ageDays = (now.getTime() - new Date(oldest.createdAt).getTime()) / DAY_MS;
    const why =
      sorted.length >= settings.cardMinItems
        ? `${sorted.length} open items (sweep.cardMinItems ${settings.cardMinItems})`
        : ageDays >= settings.cardMaxAgeDays
          ? `its oldest item is ${Math.floor(ageDays)} days old (sweep.cardMaxAgeDays ${settings.cardMaxAgeDays})`
          : null;
    if (why) dueAreas.push({ area, oldest, items: sorted, why });
  }
  const left = settings.cardsPerDay - upkeep.madeToday;
  if (left <= 0 || dueAreas.length === 0) return [];
  const groupOf = upkeep.groupOf ?? (() => "");
  const groups = new Map<string, DueArea[]>();
  for (const a of dueAreas.sort((x, y) => byAge(x.oldest, y.oldest)))
    groups.set(groupOf(a.area), [...(groups.get(groupOf(a.area)) ?? []), a]);
  return [...groups.values()].slice(0, left).map((areas) => ({
    area: areas[0]?.area ?? "",
    areas: areas.map((a) => a.area),
    items: interleave(areas, Math.max(settings.cardMaxItems, areas.length)),
    why: areas.length === 1 ? (areas[0]?.why ?? "") : areas.map((a) => `${a.area}: ${a.why}`).join("; "),
  }));
}

const byAge = (a: SweepItem, b: SweepItem): number => a.createdAt.localeCompare(b.createdAt) || a.id - b.id;
