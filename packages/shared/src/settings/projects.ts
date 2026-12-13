import { z } from "zod";

/** `projects`: where new projects are cloned. */
export const projectsSection = z.object({ root: z.string().min(1) });
