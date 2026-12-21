import { z } from "zod";

/**
 * A point in time: whole milliseconds since the Unix epoch.
 * The kernel receives every instant as a parameter and never reads the clock.
 */
export const InstantSchema = z.number().int().nonnegative().brand("Instant");
export type Instant = z.infer<typeof InstantSchema>;
