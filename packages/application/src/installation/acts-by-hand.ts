import { InstantSchema } from "@boros/kernel";
import { z } from "zod";
import type { Application } from "../ports.ts";

const CHANGES_OF_SERVICE = ["installed", "removed"] as const;

export const StopByHandSchema = z
  .object({
    kind: z.literal("stoppedByHand"),
    borosWasWorking: z.boolean(),
    runsAndGatesEnded: z.int().nonnegative(),
    at: InstantSchema,
  })
  .readonly();
export type StopByHand = z.infer<typeof StopByHandSchema>;

export const ServiceChangeByHandSchema = z
  .object({
    kind: z.literal("serviceChangedByHand"),
    change: z.enum(CHANGES_OF_SERVICE),
    at: InstantSchema,
  })
  .readonly();
export type ServiceChangeByHand = z.infer<typeof ServiceChangeByHandSchema>;

export function recordActByHand(
  app: Pick<Application, "store">,
  act: StopByHand | ServiceChangeByHand,
): Promise<void> {
  return app.store.transaction((tx) => tx.recordInstallation(act));
}
