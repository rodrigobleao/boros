/** Word overlap (shared words over all words) from which two lessons count as the same rule. */
export const LESSON_OVERLAP = 0.6;

const CARD_SUFFIX = / \([A-Z][A-Z0-9]*-\d+\)$/;

/** The words of a lesson, lower case, without its trailing card id. */
export function lessonWords(text: string): Set<string> {
  return new Set(
    text
      .replace(CARD_SUFFIX, "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

/** Share of words two lessons have in common: 1 for the same words, 0 for none. */
export function wordOverlap(a: string, b: string): number {
  const x = lessonWords(a);
  const y = lessonWords(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

/** The first of `lines` that a lesson near-duplicates, if any. */
export function coveringLine(text: string, lines: string[]): string | undefined {
  return lines.find((line) => wordOverlap(text, line) >= LESSON_OVERLAP);
}
