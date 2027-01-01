type Lines = readonly string[];

export type MoveBetweenLines = Readonly<{ kind: "kept" | "removed" | "added"; from: number; to: number }>;

export type HunkBetweenLines = Readonly<{ from: number; until: number; added: Lines }>;

type CountOfLinesKept = (from: number, to: number) => number;

function countLinesKeptFromEachPair(before: Lines, after: Lines): CountOfLinesKept {
  const kept: number[][] = [];
  const keptAt = (from: number, to: number) => kept[from]?.[to] ?? 0;
  const afterFromLast = [...after.entries()].toReversed();
  for (const [from, line] of [...before.entries()].toReversed()) {
    const row: number[] = [];
    kept[from] = row;
    for (const [to, other] of afterFromLast)
      row[to] =
        line === other ? keptAt(from + 1, to + 1) + 1 : Math.max(keptAt(from + 1, to), keptAt(from, to + 1));
  }
  return keptAt;
}

export function listMovesBetween(before: Lines, after: Lines): MoveBetweenLines[] {
  const keptAt = countLinesKeptFromEachPair(before, after);
  const moves: MoveBetweenLines[] = [];
  let from = 0;
  let to = 0;
  while (from < before.length || to < after.length) {
    const isRemoval = from < before.length && keptAt(from + 1, to) >= keptAt(from, to + 1);
    const kind = before[from] === after[to] ? "kept" : isRemoval ? "removed" : "added";
    moves.push({ kind, from, to });
    if (kind !== "added") from += 1;
    if (kind !== "removed") to += 1;
  }
  return moves;
}

export function listHunksBetween(before: Lines, after: Lines): HunkBetweenLines[] {
  const kept = listMovesBetween(before, after).filter(({ kind }) => kind === "kept");
  const hunks: HunkBetweenLines[] = [];
  let from = 0;
  let to = 0;
  for (const next of [...kept, { from: before.length, to: after.length }]) {
    if (next.from > from || next.to > to)
      hunks.push({ from, until: next.from, added: after.slice(to, next.to) });
    from = next.from + 1;
    to = next.to + 1;
  }
  return hunks;
}

export function listLinesPossiblyRemoved(before: Lines, after: Lines): number[] {
  const keptAfter = countLinesKeptFromEachPair(before, after);
  const keptUpTo = countLinesKeptFromEachPair(before.toReversed(), after.toReversed());
  const cutsOfAfter = [...after.keys(), after.length];
  const mostKeptWithout = (line: number) =>
    cutsOfAfter.map((cut) => keptUpTo(before.length - line, after.length - cut) + keptAfter(line + 1, cut));
  return [...before.keys()].filter((line) => mostKeptWithout(line).includes(keptAfter(0, 0)));
}
