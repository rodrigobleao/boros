import { z } from "zod";
import { StreamIdSchema } from "../shared/ids.ts";

export const steeringBesideWorkSchemas = [
  z.object({ type: z.literal("AfterReplaced"), replaced: StreamIdSchema, replacement: StreamIdSchema }),
  z.object({ type: z.literal("UrgencySaid") }),
  z.object({ type: z.literal("UrgencyTakenBack") }),
] as const;
