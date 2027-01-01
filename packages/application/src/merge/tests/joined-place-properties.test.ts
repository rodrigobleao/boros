import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { joinChangesOfBothSides } from "../joined-place.ts";

type Side = "trunk" | "stream";
type LineOfBase = Readonly<{
  text: string;
  deletedBy: readonly Side[];
  addedBefore: Readonly<Record<Side, readonly string[]>>;
}>;

const DELETED_BY_ONE_AT_MOST: readonly (readonly Side[])[] = [[], [], ["trunk"], ["stream"]];
const DELETED_BY_ANY: readonly (readonly Side[])[] = [...DELETED_BY_ONE_AT_MOST, ["trunk", "stream"]];

const addedByEach = fc.record({
  trunk: fc.array(fc.constantFrom("t1\n", "t2\n"), { maxLength: 3 }),
  stream: fc.array(fc.constantFrom("s1\n", "s2\n"), { maxLength: 3 }),
});

function basesWithChanges(deletions: readonly (readonly Side[])[], areLinesDistinct: boolean) {
  const line = fc.record({
    text: fc.constantFrom("a\n", "b\n", "}\n"),
    deletedBy: fc.constantFrom(...deletions),
    addedBefore: addedByEach,
  });
  return fc.record({
    lines: fc
      .array(line, { maxLength: 8 })
      .map((lines): LineOfBase[] =>
        areLinesDistinct ? lines.map((one, index) => ({ ...one, text: `${index}${one.text}` })) : lines,
      ),
    addedLast: addedByEach,
  });
}

type BaseWithChanges = Readonly<{ lines: readonly LineOfBase[]; addedLast: LineOfBase["addedBefore"] }>;

function placeOf({ lines, addedLast }: BaseWithChanges) {
  const writtenBy = (side: Side) => [
    ...lines.flatMap(({ text, deletedBy, addedBefore }) => [
      ...addedBefore[side],
      ...(deletedBy.includes(side) ? [] : [text]),
    ]),
    ...addedLast[side],
  ];
  return { base: lines.map(({ text }) => text), trunk: writtenBy("trunk"), stream: writtenBy("stream") };
}

function expectChangesOfBothSidesIn(joined: readonly string[], { lines, addedLast }: BaseWithChanges): void {
  const addedBy = (side: Side) => [
    ...lines.flatMap(({ addedBefore }) => addedBefore[side]),
    ...addedLast[side],
  ];
  const untouched = lines.filter(({ deletedBy }) => deletedBy.length === 0).map(({ text }) => text);
  expect(joined.filter((line) => line.startsWith("t"))).toEqual(addedBy("trunk"));
  expect(joined.filter((line) => line.startsWith("s"))).toEqual(addedBy("stream"));
  expect(joined.filter((line) => !/^[ts]/.test(line))).toEqual(untouched);
}

function timesIn(lines: readonly string[], wanted: string): number {
  return lines.filter((line) => line === wanted).length;
}

describe("the joining of the changes of two sides, over generated bases and changes", () => {
  it("joins whenever no line was touched by both, with each added line, no deleted one and the others in order", async () => {
    await fc.assert(
      fc.property(basesWithChanges(DELETED_BY_ONE_AT_MOST, true), (changes) => {
        const joined = joinChangesOfBothSides(placeOf(changes));
        expect(joined.kind).toBe("joined");
        expectChangesOfBothSidesIn(joined.kind === "joined" ? joined.lines : [], changes);
      }),
    );
  });

  it("holds the same of every place it joins when lines of the base repeat, and does join such places", async () => {
    let placesJoined = 0;
    await fc.assert(
      fc.property(basesWithChanges(DELETED_BY_ONE_AT_MOST, false), (changes) => {
        const joined = joinChangesOfBothSides(placeOf(changes));
        if (joined.kind !== "joined") return;
        placesJoined += 1;
        expectChangesOfBothSidesIn(joined.lines, changes);
      }),
    );
    expect(placesJoined).toBeGreaterThan(0);
  });

  it("never joins when both sides deleted one line, also among equal lines", async () => {
    const touchedByBoth = fc
      .boolean()
      .chain((areLinesDistinct) => basesWithChanges(DELETED_BY_ANY, areLinesDistinct))
      .filter(({ lines }) => lines.some(({ deletedBy }) => deletedBy.length > 1));
    await fc.assert(
      fc.property(touchedByBoth, (changes) => {
        expect(joinChangesOfBothSides(placeOf(changes))).toEqual({ kind: "cannot_be_joined" });
      }),
      { numRuns: 500 },
    );
  });

  it("counts each line as both sides left it, and glues none, whatever the three hold", async () => {
    const texts = fc
      .tuple(
        fc.array(fc.constantFrom("a\n", "b\n", "c\n"), { maxLength: 5 }),
        fc.constantFrom([], [], ["a"], ["b"]),
      )
      .map(([ended, last]) => [...ended, ...last]);
    let placesJoined = 0;
    await fc.assert(
      fc.property(texts, texts, texts, (base, trunk, stream) => {
        const joined = joinChangesOfBothSides({ base, trunk, stream });
        if (joined.kind !== "joined") return;
        placesJoined += 1;
        for (const line of new Set([...base, ...trunk, ...stream]))
          expect(timesIn(joined.lines, line)).toBe(
            timesIn(trunk, line) + timesIn(stream, line) - timesIn(base, line),
          );
        expect(joined.lines.slice(0, -1).filter((line) => !line.endsWith("\n"))).toEqual([]);
      }),
      { numRuns: 1_000 },
    );
    expect(placesJoined).toBeGreaterThan(0);
  });
});
