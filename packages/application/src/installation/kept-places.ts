import { InstantSchema, type KeptPlaces } from "@boros/kernel";
import { z } from "zod";
import { EffectRefSchema } from "../agent/run-contract.ts";
import type { Awaitable } from "../ports.ts";

export const CheckOutOfTimeSchema = z.object({ round: EffectRefSchema, at: InstantSchema }).readonly();
export type CheckOutOfTime = z.infer<typeof CheckOutOfTimeSchema>;

export interface PlacesKeeper {
  keepPlaces(places: KeptPlaces): Awaitable<void>;
  keptPlaces(): Awaitable<KeptPlaces | undefined>;
  noteCheckOutOfTime(check: CheckOutOfTime): Awaitable<void>;
  lastCheckOutOfTime(): Awaitable<CheckOutOfTime | undefined>;
}

export function isRoundOfCheckNoted(noted: CheckOutOfTime | undefined, { round }: CheckOutOfTime): boolean {
  return noted?.round.stream === round.stream && noted.round.id === round.id;
}
