import { z } from "zod";

/** `web`: the port the heart serves the app and its API on. */
export const webSection = z.object({ port: z.number().int().min(1024).max(65535) });
