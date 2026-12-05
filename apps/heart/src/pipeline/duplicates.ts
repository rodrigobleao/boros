const STOP = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "does",
  "for",
  "from",
  "in",
  "is",
  "it",
  "its",
  "not",
  "of",
  "on",
  "or",
  "the",
  "to",
  "under",
  "when",
  "with",
]);

/** The words that carry a title's meaning: lower case, no stop words, plurals and -ed/-ing folded. */
function words(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length > 0 && !STOP.has(w))
      .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w)),
  );
}

/**
 * Whether a fang's finding repeats an open card. In the card's own file, close titles are enough; in another file
 * they must also share at least three meaningful words, so a short, common title ("Unused import") about another
 * file stays a problem of its own.
 */
export function sameProblem(
  finding: { title: string; path: string },
  card: { title: string; writeScope: string[] },
): boolean {
  const a = words(finding.title);
  const b = words(card.title);
  const shared = [...a].filter((w) => b.has(w)).length;
  const union = new Set([...a, ...b]).size;
  const close = union > 0 && shared / union >= 0.5;
  if (card.writeScope.includes(finding.path)) return close;
  return close && shared >= 3;
}
