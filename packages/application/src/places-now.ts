import type { PlacesOpen } from "@boros/kernel";
import type { Application } from "./ports.ts";
import { readPlacesOpenNow } from "./run.ts";
import { oneLine } from "./text.ts";

const FREE_MEMORY_ROUNDING_STEP_MEGABYTES = 100;

export type PlacesOpenNow = { readonly open: number; readonly highest: number; readonly why: string };

function roundFreeMemoryToStep(megabytes: number, round: (steps: number) => number): number {
  return round(megabytes / FREE_MEMORY_ROUNDING_STEP_MEGABYTES) * FREE_MEMORY_ROUNDING_STEP_MEGABYTES;
}

function explainPlacesOpen({ open, why: reading }: PlacesOpen): string {
  switch (reading.kind) {
    case "unwatched":
      return "The policy sets no limit on the load or the free memory of the machine, so the highest number is open.";
    case "under": {
      const load = Math.floor(reading.load);
      const megabytes = roundFreeMemoryToStep(reading.freeMemoryMegabytes, Math.ceil);
      return `The machine is within the limits of the policy: its load is about ${load}, and about ${megabytes} MB of its memory are free.`;
    }
    case "over": {
      if (reading.passed === "load") {
        return `Held at ${open} because the load of the machine, about ${Math.ceil(reading.found)}, is over the limit of ${reading.limit} of the policy.`;
      }
      const megabytes = roundFreeMemoryToStep(reading.found, Math.floor);
      return `Held at ${open} because about ${megabytes} MB of the memory of the machine are free, under the floor of ${reading.limit} MB of the policy.`;
    }
    case "unread":
      return `Held at ${open} because the load and the free memory of the machine could not be read. ${oneLine(reading.why)}`;
  }
}

export async function explainPlacesOpenNow(app: Application): Promise<PlacesOpenNow> {
  const places = await readPlacesOpenNow(app);
  return { open: places.open, highest: app.policy.maxConcurrentStreams, why: explainPlacesOpen(places) };
}
