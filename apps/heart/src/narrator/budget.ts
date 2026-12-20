import type { Db } from "../db/database";
import type { Economy } from "../feast/economy";

/**
 * May the narrator's writing role spend usage now (boros#314)? Never while an eat is paused because the usage budget
 * is used up, nor while the window Feast plans around is known full: card work comes first, and the narrations keep
 * their template until there is room. An unknown reading holds nothing back.
 */
export function usageAllowsNarration(economy: Pick<Economy, "quotaRoom" | "windowPct">, db: Db): boolean {
  if (db.get("SELECT 1 AS x FROM eats WHERE state = 'paused' AND reason = 'usage' LIMIT 1")) return false;
  return economy.quotaRoom() || economy.windowPct() === null;
}
