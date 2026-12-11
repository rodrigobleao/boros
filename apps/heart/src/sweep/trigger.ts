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

/** A sweep card to create: its area and the items it takes, oldest first. */
export interface DueSweep {
  area: string;
  items: SweepItem[];
  /** Why now: which trigger fired. */
  why: string;
}

/**
 * The sweep cards due (HEART-125): an area with `cardMinItems` open items, or whose oldest open item is
 * `cardMaxAgeDays` old, gets one card of at most `cardMaxItems` items, oldest first; never an area in `busy` (one of
 * its sweep cards is open). `areaKey` names an item's area (its repository and folder).
 */
export function dueSweeps(
  open: SweepItem[],
  areaKey: (item: SweepItem) => string,
  busy: ReadonlySet<string>,
  settings: Settings["sweep"],
  now: Date,
): DueSweep[] {
  const byArea = new Map<string, SweepItem[]>();
  for (const item of open) {
    const area = areaKey(item);
    byArea.set(area, [...(byArea.get(area) ?? []), item]);
  }
  const due: DueSweep[] = [];
  for (const [area, items] of byArea) {
    if (busy.has(area)) continue;
    const sorted = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
    const oldest = sorted[0];
    if (!oldest) continue;
    const ageDays = (now.getTime() - new Date(oldest.createdAt).getTime()) / DAY_MS;
    const why =
      sorted.length >= settings.cardMinItems
        ? `${sorted.length} open items (sweep.cardMinItems ${settings.cardMinItems})`
        : ageDays >= settings.cardMaxAgeDays
          ? `its oldest item is ${Math.floor(ageDays)} days old (sweep.cardMaxAgeDays ${settings.cardMaxAgeDays})`
          : null;
    if (why) due.push({ area, items: sorted.slice(0, settings.cardMaxItems), why });
  }
  return due;
}
