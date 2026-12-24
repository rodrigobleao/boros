import type { z } from "zod";

/**
 * What zod says of a value that a schema refuses, at the field of that path, or of the value as a
 * whole when no field is named. A test asserts the sentence that boros writes around it and takes
 * this part from zod as it runs, so a new wording of zod fails no test while boros says the same.
 */
export function zodSays(schema: z.ZodType, value: unknown, field = ""): string {
  const issues = schema.safeParse(value).error?.issues ?? [];
  const found = issues.find((issue) => issue.path.join(".") === field);
  if (found === undefined) throw new Error(`The schema finds nothing wrong at "${field}".`);
  return found.message;
}
