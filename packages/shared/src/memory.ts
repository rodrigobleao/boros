import { z } from "zod";

/** What a head memory item is: a preference, a rule, a fact or a pointer to a reference. */
export const MemoryType = z.enum(["preference", "rule", "fact", "reference"]);
export type MemoryType = z.infer<typeof MemoryType>;

/** A memory item name is its file name: lower-case words joined by hyphens. */
export const MemoryName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "use lower-case letters, digits and hyphens");

/** The frontmatter of a memory file. `scope` is `global` or `project:<slug>`. */
export const MemoryFrontmatter = z.object({
  name: MemoryName,
  description: z.string().min(1),
  scope: z.string().regex(/^(global|project:[A-Za-z0-9._-]+)$/, "global or project:<slug>"),
  type: MemoryType,
  created: z.string().min(1),
  updated: z.string().min(1),
  source: z.string().optional(),
});
export type MemoryFrontmatter = z.infer<typeof MemoryFrontmatter>;

/** A memory item: its frontmatter and the body that follows it. */
export const MemoryItem = MemoryFrontmatter.extend({ body: z.string() });
export type MemoryItem = z.infer<typeof MemoryItem>;
