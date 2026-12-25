export type LineOfText = Readonly<{ line: number; text: string }>;

export type LinesCompared = Readonly<{ added: readonly LineOfText[]; removed: number }>;

export type RowBetweenTexts = Readonly<{ mark: " " | "-" | "+"; lineWithEnd: string }>;

function linesWithEndsOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function linesKeptFromEachPair(before: readonly string[], after: readonly string[]): number[][] {
  const kept = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  const keptAt = (from: number, to: number) => kept[from]?.[to] ?? 0;
  for (let from = before.length - 1; from >= 0; from--) {
    const row = kept[from] ?? [];
    for (let to = after.length - 1; to >= 0; to--)
      row[to] =
        before[from] === after[to]
          ? keptAt(from + 1, to + 1) + 1
          : Math.max(keptAt(from + 1, to), keptAt(from, to + 1));
  }
  return kept;
}

export function rowsBetweenTexts(beforeText: string, afterText: string): RowBetweenTexts[] {
  const before = linesWithEndsOf(beforeText);
  const after = linesWithEndsOf(afterText);
  const kept = linesKeptFromEachPair(before, after);
  const keptAt = (from: number, to: number) => kept[from]?.[to] ?? 0;
  const rows: RowBetweenTexts[] = [];
  let from = 0;
  let to = 0;
  while (from < before.length || to < after.length) {
    const isSame = from < before.length && to < after.length && before[from] === after[to];
    const isRemoval = !isSame && from < before.length && keptAt(from + 1, to) >= keptAt(from, to + 1);
    if (isSame) rows.push({ mark: " ", lineWithEnd: after[to] ?? "" });
    else if (isRemoval) rows.push({ mark: "-", lineWithEnd: before[from] ?? "" });
    else rows.push({ mark: "+", lineWithEnd: after[to] ?? "" });
    if (isSame || isRemoval) from += 1;
    if (!isRemoval) to += 1;
  }
  return rows;
}

export function compareLinesOfTexts(beforeText: string, afterText: string): LinesCompared {
  const rows = rowsBetweenTexts(beforeText, afterText);
  const added = rows
    .filter(({ mark }) => mark !== "-")
    .flatMap(({ mark, lineWithEnd }, index) =>
      mark === "+" ? [{ line: index + 1, text: lineWithEnd.replace(/\n$/, "") }] : [],
    );
  return { added, removed: rows.filter(({ mark }) => mark === "-").length };
}
