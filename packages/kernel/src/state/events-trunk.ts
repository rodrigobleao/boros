import { z } from "zod";
import { PlaceSchema } from "../plan/place.ts";
import { SummarySchema } from "../plan/plan.ts";
import { GateFailureSchema } from "../plan/run.ts";

export const trunkEventSchemas = [
  z.object({ type: z.literal("TrunkAskedAgain"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkPassed"), standsOn: PlaceSchema.optional() }),
  z.object({ type: z.literal("TrunkFailed"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkUnread"), why: SummarySchema }),
] as const;
