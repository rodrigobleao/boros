/**
 * Find the card that turns a red batch red, given a test of the batch's first cards together on top of the default
 * branch (true: green). Halves the cards after the longest prefix known green until one is left: that card is the
 * culprit. `green` is the prefix found green ahead of it (it may merge at once); the cards after the culprit were
 * not tested without it and go back to the queue.
 *
 * The whole batch is known red: it is never tested again. log2(n) tests at most.
 */
export async function findCulprit<T>(
  batch: readonly T[],
  test: (cards: T[]) => Promise<boolean>,
): Promise<{ culprit: T; green: T[]; after: T[] } | null> {
  const first = batch[0];
  if (first === undefined) return null;
  let green: T[] = [];
  /** The suspects: a red run of green + suspects is known. */
  let suspects = [...batch];
  while (suspects.length > 1) {
    const half = suspects.slice(0, Math.ceil(suspects.length / 2));
    if (await test([...green, ...half])) {
      green = [...green, ...half];
      suspects = suspects.slice(half.length);
    } else suspects = half;
  }
  const culprit = suspects[0] ?? first;
  const index = batch.indexOf(culprit);
  return { culprit, green, after: batch.slice(index + 1) };
}
