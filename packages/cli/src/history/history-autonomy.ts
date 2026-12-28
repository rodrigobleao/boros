import type { Tier } from "@boros/kernel";

export function autonomyShown(autonomy: Tier | undefined): string {
  return autonomy === undefined ? "" : `, autonomy ${autonomy}`;
}
