import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ID_MAX_CHARS, type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import { streamId } from "../../testing/arbitraries.ts";
import { chooseFreeNamesOfParts } from "../names-of-parts.ts";
import { MAX_PARTS_OF_REQUEST, NamesOfPartsSchema } from "../part.ts";

function namesOfParts(ownStream: string, parts: number, ...existing: string[]): readonly string[] {
  const existingStreams = new Set(existing.map((name) => StreamIdSchema.parse(name)));
  return chooseFreeNamesOfParts({ ownStream: StreamIdSchema.parse(ownStream), existingStreams }, parts);
}

describe("the names of the parts of a stream", () => {
  it("are the name of the original, a dash and the number of each part, in order", () => {
    expect(namesOfParts("sell-books", 3)).toEqual(["sell-books-1", "sell-books-2", "sell-books-3"]);
    expect(namesOfParts("sell-books", 2, "sell-books", "sell", "sell-books-3")).toEqual([
      "sell-books-1",
      "sell-books-2",
    ]);
  });

  it.each(["sell-books-1", "sell-books-2", "sell-books-3"])(
    "are all of another form when %s belongs to a stream already",
    (taken) => {
      expect(namesOfParts("sell-books", 3, taken)).toEqual([
        "sell-books-2-1",
        "sell-books-2-2",
        "sell-books-2-3",
      ]);
    },
  );

  it("are of the next form in which every one of them is free", () => {
    expect(namesOfParts("sell-books", 2, "sell-books-2", "sell-books-2-1")).toEqual([
      "sell-books-3-1",
      "sell-books-3-2",
    ]);
  });

  it("have the start cut, the same for all, when the original has the longest name there may be", () => {
    const longest = "b".repeat(64);
    expect(namesOfParts(longest, 2)).toEqual([`${"b".repeat(62)}-1`, `${"b".repeat(62)}-2`]);
    const ofTen = namesOfParts(longest, 10);
    expect(ofTen[0]).toBe(`${"b".repeat(61)}-1`);
    expect(ofTen[9]).toBe(`${"b".repeat(61)}-10`);
    expect(namesOfParts(longest, 2, `${"b".repeat(62)}-2`)).toEqual([
      `${"b".repeat(60)}-2-1`,
      `${"b".repeat(60)}-2-2`,
    ]);
  });

  it("keep the start whole up to the last character that fits", () => {
    expect(namesOfParts("b".repeat(62), 2)).toEqual([`${"b".repeat(62)}-1`, `${"b".repeat(62)}-2`]);
    expect(namesOfParts("b".repeat(63), 2)).toEqual([`${"b".repeat(62)}-1`, `${"b".repeat(62)}-2`]);
  });

  it("never are the name of the original, which a cut start may give back and nobody handed in as taken", () => {
    const original = `${"b".repeat(62)}-2`;
    expect(namesOfParts(original, 2)).toEqual([`${"b".repeat(60)}-2-1`, `${"b".repeat(60)}-2-2`]);
  });

  it("are free, whole and alike whatever the original is called, each time that one of them is taken", async () => {
    const parts = fc.integer({ min: 2, max: MAX_PARTS_OF_REQUEST });
    const takenInTurn = fc.array(fc.nat(), { maxLength: 12 });
    await fc.assert(
      fc.property(streamId, parts, takenInTurn, (ownStream, count, picks) => {
        const existingStreams = new Set<StreamId>();
        for (const pick of [...picks, 0]) {
          const names = chooseFreeNamesOfParts({ ownStream, existingStreams }, count);
          expect(NamesOfPartsSchema.parse(names)).toEqual(names);
          expect(names).toHaveLength(count);
          expect(names).not.toContain(ownStream);
          expect(names.filter((name) => existingStreams.has(name))).toEqual([]);
          const starts = names.map((name, index) => {
            expect(name.endsWith(`-${index + 1}`)).toBe(true);
            return name.slice(0, name.lastIndexOf("-"));
          });
          expect(new Set(starts).size).toBe(1);
          expect(Math.max(...names.map(({ length }) => length))).toBeLessThanOrEqual(ID_MAX_CHARS);
          const taken = names[pick % count];
          if (taken !== undefined) existingStreams.add(taken);
        }
      }),
    );
  });
});
