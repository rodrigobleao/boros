import { createHash, randomUUID } from "node:crypto";
import type { IdSource } from "@boros/application";

/**
 * How many characters of a sha256 name what an id is made from: enough for no two texts to meet,
 * and within the longest id. Hexadecimal digits are letters and digits, which every id may hold.
 */
export const DERIVED_ID_CHARS = 48;

/** The ids of boros: a new one at random, and the one that a text always gets, from its digest. */
export const IDS: IdSource = {
  next: () => randomUUID(),
  of: (text) => createHash("sha256").update(text).digest("hex").slice(0, DERIVED_ID_CHARS),
};
