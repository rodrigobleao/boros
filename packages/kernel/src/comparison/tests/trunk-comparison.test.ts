import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CommitIdSchema, MAX_SUMMARY_CHARS, PlanSchema } from "../../plan/plan.ts";
import { MAX_CHANGED_PATH_CHARS, MAX_CHANGED_PATHS } from "../../plan/risk.ts";
import { commitId } from "../../testing/arbitraries.ts";
import {
  isWorkTouchedByTrunk,
  joinComparisons,
  keepWhatMatters,
  listPathsThatMatter,
  MAX_COMPARED_ENTRIES,
  MAX_KEPT_ENTRIES,
  MAX_NAMED_PATHS_OF_ENTRY,
  type TrunkComparison,
  TrunkComparisonSchema,
  WhatEnteredTrunkSchema,
} from "../trunk-comparison.ts";

const PRICE = "packages/shop/src/price.ts";
const commitNamed = (number: number) => CommitIdSchema.parse(number.toString(16).padStart(40, "0"));

const planOf = (...steps: object[]) =>
  PlanSchema.parse(steps.map((step) => ({ title: "Do it", instructions: "Do it.", ...step })));

const atFirstStep = (...steps: object[]) => ({ plan: planOf(...steps), step: 0, allSealed: false });

const saying = (instructions: string) => atFirstStep({ instructions });

const isNamedBy = (instructions: string, path = PRICE) =>
  listPathsThatMatter([path], [], saying(instructions)).length === 1;

describe("the files of what entered the trunk that matter to the work of a stream", () => {
  it("are those that the stream changed, in the order of the entry", () => {
    const paths = ["b.ts", "c.ts", "a.ts"];
    expect(listPathsThatMatter(paths, ["a.ts", "z.ts", "b.ts"], saying("Do it."))).toEqual(["b.ts", "a.ts"]);
    expect(listPathsThatMatter(paths, [], saying("Do it."))).toEqual([]);
  });

  it("are those that the paths of a step not sealed yet match", () => {
    const steps = [{ paths: ["docs/**"] }, { paths: ["src/*.ts"] }, { paths: ["tools/a.ts"] }];
    const entered = ["docs/a.md", "src/b.ts", "src/deep/b.ts", "tools/a.ts"];
    const at = (step: number, allSealed = false) =>
      listPathsThatMatter(entered, [], { plan: planOf(...steps), step, allSealed });
    expect(at(0)).toEqual(["docs/a.md", "src/b.ts", "tools/a.ts"]);
    expect(at(1)).toEqual(["src/b.ts", "tools/a.ts"]);
    expect(at(2)).toEqual(["tools/a.ts"]);
    expect(at(2, true)).toEqual([]);
  });

  it("are those that the instructions of a step not sealed yet write, and not of one that is sealed", () => {
    const plan = planOf({ instructions: `Change ${PRICE}.` }, { instructions: "Write the text." });
    const named = (step: number) => listPathsThatMatter([PRICE], [], { plan, step, allSealed: false });
    expect(named(0)).toEqual([PRICE]);
    expect(named(1)).toEqual([]);
  });

  it.each([
    `Change ${PRICE} so that it counts cents.`,
    PRICE,
    `Change \`${PRICE}\`.`,
    `Change (${PRICE}), then the text.`,
    `Change ./${PRICE}:12 first.`,
    "Change shop/src/price.ts.",
    "Change src/price.ts",
    "Change ./src/price.ts",
    "See other/src/price.ts and src/price.ts",
    "See src/price.tsx, src/price.ts.old and src/price.ts.",
  ])("are named whole, or from one of their folders on: %s", (instructions) => {
    expect(isNamedBy(instructions)).toBe(true);
  });

  it.each([
    "Change price.ts.",
    "Change the price.",
    "Change other/src/price.ts.",
    "Change my-src/price.ts.",
    "Change _src/price.ts.",
    "Change é/src/price.ts.",
    "Change src/price.tsx.",
    "Change src/price.ts.old.",
    "Change src/price.ts/a.ts.",
    "Change src/price.ts-old.",
    "Change ../src/price.ts.",
  ])("are not named by a longer path, by another or by a name with no folder: %s", (instructions) => {
    expect(isNamedBy(instructions)).toBe(false);
  });

  it("are named by their name alone when they are in no folder", () => {
    expect(isNamedBy("Change README.md.", "README.md")).toBe(true);
    expect(isNamedBy("Change ./README.md.", "README.md")).toBe(true);
    expect(isNamedBy("Change docs/README.md.", "README.md")).toBe(false);
  });
});

const entryOf = (number: number, paths: readonly string[]) => ({
  commit: commitNamed(number),
  title: `feat: entry ${number}`,
  paths: [...paths],
});

const enteredWith = (entries: ReturnType<typeof entryOf>[], pathsOfStream: string[] = ["a.ts"]) =>
  keepWhatMatters({ from: commitNamed(1), to: commitNamed(2), entries, pathsOfStream }, saying("Do it."));

const numbersUpTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe("what is kept of a comparison with the trunk", () => {
  it("is each entry with its commit, its title and the files that matter", () => {
    const kept = enteredWith([entryOf(3, ["b.ts"]), entryOf(4, ["b.ts", "a.ts"])]);
    expect(kept).toStrictEqual({
      from: commitNamed(1),
      to: commitNamed(2),
      entries: [entryOf(4, ["a.ts"]), entryOf(3, [])],
    });
    expect(isWorkTouchedByTrunk(kept)).toBe(true);
    expect(isWorkTouchedByTrunk(enteredWith([entryOf(3, ["b.ts"])]))).toBe(false);
  });

  it("is as many entries as may be kept, the ones that touch the work first, and how many were left out", () => {
    const quiet = (count: number) => numbersUpTo(count).map((number) => entryOf(number, []));
    const touching = entryOf(5_000, ["a.ts"]);
    const atLimit = enteredWith([...quiet(MAX_KEPT_ENTRIES - 1), touching]);
    expect(atLimit.entries).toEqual([touching, ...quiet(MAX_KEPT_ENTRIES - 1)]);
    expect(atLimit).not.toHaveProperty("entriesLeftOut");
    const past = enteredWith([...quiet(MAX_KEPT_ENTRIES + 1), touching]);
    expect(past.entries).toEqual([touching, ...quiet(MAX_KEPT_ENTRIES - 1)]);
    expect(past.entriesLeftOut).toBe(2);
  });

  it("is as many files of an entry as may be named, and how many more there are", () => {
    const files = (count: number) => numbersUpTo(count).map((number) => `src/${number}.ts`);
    const keptOf = (count: number) => enteredWith([entryOf(3, files(count))], files(count)).entries;
    expect(keptOf(MAX_NAMED_PATHS_OF_ENTRY)).toStrictEqual([entryOf(3, files(MAX_NAMED_PATHS_OF_ENTRY))]);
    expect(keptOf(MAX_NAMED_PATHS_OF_ENTRY + 2)).toStrictEqual([
      { ...entryOf(3, files(MAX_NAMED_PATHS_OF_ENTRY)), pathsLeftOut: 2 },
    ]);
  });
});

describe("two comparisons of the same work, joined", () => {
  const first: TrunkComparison = {
    from: commitNamed(1),
    to: commitNamed(3),
    entries: [entryOf(2, ["a.ts"]), entryOf(3, [])],
  };
  const second: TrunkComparison = {
    from: commitNamed(3),
    to: commitNamed(5),
    entries: [entryOf(5, ["b.ts"]), entryOf(4, [])],
  };

  it("go from where the first began to the trunk of the last, with the entries of both", () => {
    expect(joinComparisons(first, second)).toStrictEqual({
      from: commitNamed(1),
      to: commitNamed(5),
      entries: [entryOf(2, ["a.ts"]), entryOf(5, ["b.ts"]), entryOf(3, []), entryOf(4, [])],
    });
  });

  it("name an entry of both once, as the last one read it", () => {
    const readAgain = { ...second, entries: [entryOf(2, []), entryOf(3, ["b.ts"])] };
    expect(joinComparisons(first, readAgain).entries).toEqual([entryOf(3, ["b.ts"]), entryOf(2, [])]);
  });

  it.each([
    [undefined, 4, 4],
    [3, undefined, 3],
    [3, 4, 7],
  ])("leave out what each left out: %s and %s", (ofFirst, ofSecond, inAll) => {
    const leftOut = (count: number | undefined) => (count === undefined ? {} : { entriesLeftOut: count });
    const joined = joinComparisons({ ...first, ...leftOut(ofFirst) }, { ...second, ...leftOut(ofSecond) });
    expect(joined.entriesLeftOut).toBe(inAll);
  });

  it("fit what an event may hold, lose no count and keep every entry that touches the work while there is room", async () => {
    const entry = fc.record({
      commit: commitId,
      title: fc.constant("feat: a change"),
      paths: fc.constantFrom<string[]>([], ["a.ts"]),
    });
    const entries = fc.uniqueArray(entry, {
      minLength: 1,
      maxLength: MAX_KEPT_ENTRIES,
      size: "max",
      selector: ({ commit }) => commit,
    });
    await fc.assert(
      fc.property(entries, entries, (earlier, later) => {
        const joined = joinComparisons({ ...first, entries: earlier }, { ...second, entries: later });
        expect(TrunkComparisonSchema.safeParse(joined).success).toBe(true);
        const commits = new Set([...earlier, ...later].map(({ commit }) => commit));
        expect(new Set(joined.entries.map(({ commit }) => commit)).size).toBe(joined.entries.length);
        expect(joined.entries.length + (joined.entriesLeftOut ?? 0)).toBe(commits.size);
        const touching = joined.entries.filter(({ paths }) => paths.length > 0).length;
        expect(joined.entries.slice(0, touching).every(({ paths }) => paths.length > 0)).toBe(true);
      }),
    );
  });
});

describe("the limits of a comparison", () => {
  const entered = { from: commitNamed(1), to: commitNamed(2), entries: [entryOf(2, [])], pathsOfStream: [] };
  const many = <Item>(count: number, item: Item): Item[] => Array.from({ length: count }, () => item);
  const isRead = (rest: object) => WhatEnteredTrunkSchema.safeParse({ ...entered, ...rest }).success;
  const isKept = (rest: object) => {
    const { pathsOfStream: _pathsOfStream, ...kept } = entered;
    return TrunkComparisonSchema.safeParse({ ...kept, ...rest }).success;
  };

  it("hold what is read of the trunk", () => {
    const entry = entryOf(2, []);
    const withPaths = (count: number) => ({ entries: [{ ...entry, paths: many(count, "a.ts") }] });
    expect(isRead({ entries: [] })).toBe(false);
    expect(isRead({ entries: many(MAX_COMPARED_ENTRIES, entry) })).toBe(true);
    expect(isRead({ entries: many(MAX_COMPARED_ENTRIES + 1, entry) })).toBe(false);
    expect(isRead(withPaths(MAX_CHANGED_PATHS))).toBe(true);
    expect(isRead(withPaths(MAX_CHANGED_PATHS + 1))).toBe(false);
    expect(isRead({ pathsOfStream: many(MAX_CHANGED_PATHS, "a.ts") })).toBe(true);
    expect(isRead({ pathsOfStream: many(MAX_CHANGED_PATHS + 1, "a.ts") })).toBe(false);
    expect(isRead({ pathsOfStream: [""] })).toBe(false);
    expect(isRead({ pathsOfStream: ["x".repeat(MAX_CHANGED_PATH_CHARS)] })).toBe(true);
    expect(isRead({ pathsOfStream: ["x".repeat(MAX_CHANGED_PATH_CHARS + 1)] })).toBe(false);
    expect(isRead({ entries: [{ ...entry, title: "x".repeat(MAX_SUMMARY_CHARS) }] })).toBe(true);
    expect(isRead({ entries: [{ ...entry, title: "x".repeat(MAX_SUMMARY_CHARS + 1) }] })).toBe(false);
  });

  it("are a hundred entries kept, with twenty files named of each, of five thousand read", () => {
    expect([MAX_KEPT_ENTRIES, MAX_NAMED_PATHS_OF_ENTRY, MAX_COMPARED_ENTRIES]).toEqual([100, 20, 5_000]);
  });

  it("hold what is kept of it", () => {
    const entry = entryOf(2, []);
    const withPaths = (count: number) => ({ entries: [{ ...entry, paths: many(count, "a.ts") }] });
    const withPathsLeftOut = (pathsLeftOut: number) => ({ entries: [{ ...entry, pathsLeftOut }] });
    expect(isKept({ entries: [] })).toBe(false);
    expect(isKept({ entries: many(MAX_KEPT_ENTRIES, entry) })).toBe(true);
    expect(isKept({ entries: many(MAX_KEPT_ENTRIES + 1, entry) })).toBe(false);
    expect(isKept(withPaths(MAX_NAMED_PATHS_OF_ENTRY))).toBe(true);
    expect(isKept(withPaths(MAX_NAMED_PATHS_OF_ENTRY + 1))).toBe(false);
    expect([0, 1, 1.5].map((count) => isKept({ entriesLeftOut: count }))).toEqual([false, true, false]);
    expect([0, 1, 1.5].map((count) => isKept(withPathsLeftOut(count)))).toEqual([false, true, false]);
  });
});
