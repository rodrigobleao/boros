import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type KeptLists,
  keepLineOfRefusedLists,
  MAX_KEPT_LISTS_CHARS,
  NO_LISTS_YET,
  readKeptLists,
} from "../kept-refused-lists.ts";
import { tellUnnoticedChanges } from "../unnoticed-changes.ts";

const OPENING = "The mutation gate refused these lines of the change:";
const LEFT_OUT = "7 refused lines are left out of the list below for want of room: see above.";
const CUT = undefined;

const keepLines = (lines: readonly (string | undefined)[]): KeptLists =>
  lines.reduce<KeptLists>((kept, line) => keepLineOfRefusedLists(kept, line), NO_LISTS_YET);

const keptOf = (...lines: readonly (string | undefined)[]) => readKeptLists(keepLines(lines));

const tell = (printedLists: string) =>
  tellUnnoticedChanges(
    { wrongChanges: { name: "mutation", command: ["again"], timeoutMs: 1_000 } },
    { refusing: [{ name: "mutation", printedLists }], didEveryOtherCheckPass: true },
  );

const LINE = fc.constantFrom(
  OPENING,
  `${OPENING}\r`,
  ` ${OPENING}`,
  "src/a.ts:1 one",
  "src/a.ts:1 two\r",
  "src/b.ts:2 three",
  "src/c.ts:3",
  LEFT_OUT,
  `src/d.ts:4 \`say("${LEFT_OUT}")\` left out`,
  "",
  "Shard 2 of 16:",
);

describe("the lists of refused lines that are kept of a log", () => {
  it("tell what the whole log tells", async () => {
    await fc.assert(
      fc.property(fc.array(LINE, { maxLength: 14 }), (lines) => {
        expect(tell(keptOf(...lines))).toStrictEqual(tell(lines.join("\n")));
      }),
      { numRuns: 1_000 },
    );
  });

  it("are each list up to the line that ends it, and the lines that say that some were left out", () => {
    const list = [OPENING, "src/a.ts:1 one", "Shard 2 of 16:"];
    const read = [
      "src/z.ts:9 seen",
      ...list,
      "src/y.ts:8 seen",
      "What to do.",
      LEFT_OUT,
      ...list,
      "The end.",
    ];
    expect(keptOf(...read)).toBe(`${[...list, LEFT_OUT, ...list].join("\n")}\n`);
  });

  it("hold no line after one that only names a place and holds the words for lines that were left out", () => {
    const held = `src/d.ts:4 \`say("${LEFT_OUT}")\` left out`;
    expect(keptOf(held, "src/b.ts:2 two")).toBe(`${held}\n`);
  });

  it("lose only the carriage return that ends a line", () => {
    expect(keptOf(`${OPENING}\r`, "src/a.ts:1 one\rtwo\r")).toBe(`${OPENING}\nsrc/a.ts:1 one\rtwo\n`);
  });

  it("are lost when the start of a line of a list was cut, whatever comes after it", () => {
    expect(keptOf(OPENING, "src/a.ts:1 one", CUT, "", OPENING, "src/b.ts:2 two")).toBe("");
    const outside = [CUT, OPENING, "src/a.ts:1 one", "", CUT];
    expect(keptOf(...outside)).toBe(`${OPENING}\nsrc/a.ts:1 one\n\n`);
  });

  it("are lost once they are longer than what is kept of them", () => {
    const place = "src/a.ts:1 ";
    const wrong = "w".repeat(MAX_KEPT_LISTS_CHARS - `${OPENING}\n${place}\n`.length);
    expect(keptOf(OPENING, `${place}${wrong}`)).toHaveLength(MAX_KEPT_LISTS_CHARS);
    expect(keptOf(OPENING, `${place}${wrong}w`, OPENING, "src/b.ts:2 two")).toBe("");
  });
});
