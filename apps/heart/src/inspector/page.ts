import { maskSecrets } from "../transcripts/mask";

/** The most characters one inspector answer holds; a longer one is cut into pages. */
export const PAGE_CHARS = 20_000;

/** Room kept in a page for the note that says how to read the next one. */
const NOTE_ROOM = 200;

/**
 * One page of a tool's output, secrets masked: the text from `cursor` (a character offset into the masked output),
 * at most PAGE_CHARS characters in all, with the cursor of the next page when more follows.
 */
export function page(output: string, cursor: string | undefined): string {
  const text = maskSecrets(output);
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0 || (start > 0 && start >= text.length))
    return `Unknown cursor "${maskSecrets(String(cursor))}": call the tool again without one to start over.`;
  if (text.length - start <= PAGE_CHARS) return text.slice(start);
  const end = start + PAGE_CHARS - NOTE_ROOM;
  return `${text.slice(start, end)}\n\n[Characters ${start}–${end} of ${text.length}. Call again with the same input and cursor "${end}" for the next page.]`;
}
