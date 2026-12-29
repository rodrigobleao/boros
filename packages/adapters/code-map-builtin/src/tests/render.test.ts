import { describe, expect, it } from "vitest";
import type { FileFacts, Module } from "../modules.ts";
import { mapText } from "../render.ts";

const file = (path: string, lines: number | undefined, ...names: string[]): FileFacts => ({
  path,
  lines,
  names,
});

/** A project of four modules. By lines, the largest is the last by name, and the smallest the first. */
const project: Module[] = [
  { name: "./", files: [file("README.md", 12), file("package.json", 30)] },
  { name: "docs/", files: [file("guide.md", 80), file("logo.png", undefined)] },
  {
    name: "packages/api/",
    files: [
      file("src/index.ts", 5, "*"),
      file("src/routes.test.ts", 90),
      file("src/routes.ts", 120, "addBook", "listBooks", "removeBook", "showBook"),
    ],
  },
  {
    name: "packages/core/",
    files: [
      file("src/book.test.ts", 75),
      file("src/book.ts", 60, "Book", "BookSchema", "titleOf"),
      file("src/index.ts", 4, "Book", "BookSchema", "Shelf", "ShelfSchema", "default"),
      file("src/shelf.ts", 200, "Shelf", "ShelfSchema", "shelve", "unshelve"),
    ],
  },
];

const LEGEND =
  "Map of the project. Modules: 4. Files: 11. Lines: 676. A module is a package or a top folder. Each tracked file is listed with its number of lines, and with the names it exports when it is TypeScript or JavaScript.";

const WHOLE = [
  LEGEND,
  "./ (files: 2, lines: 42)",
  "  README.md 12",
  "  package.json 30",
  "docs/ (files: 2, lines: 80)",
  "  guide.md 80",
  "  logo.png",
  "packages/api/ (files: 3, lines: 215)",
  "  src/index.ts 5: *",
  "  src/routes.test.ts 90",
  "  src/routes.ts 120: addBook, listBooks, removeBook, showBook",
  "packages/core/ (files: 4, lines: 339)",
  "  src/book.test.ts 75",
  "  src/book.ts 60: Book, BookSchema, titleOf",
  "  src/index.ts 4: Book, BookSchema, Shelf, ShelfSchema, default",
  "  src/shelf.ts 200: Shelf, ShelfSchema, shelve, unshelve",
].join("\n");

/** Each module alone, and with its files and no names. */
const TOP = "./ (files: 2, lines: 42)";
const DOCS = "docs/ (files: 2, lines: 80)";
const API = "packages/api/ (files: 3, lines: 215)";
const CORE = "packages/core/ (files: 4, lines: 339)";
const TOP_FILES = [TOP, "  README.md 12", "  package.json 30"].join("\n");
const DOCS_FILES = [DOCS, "  guide.md 80", "  logo.png"].join("\n");
const API_FILES = [API, "  src/index.ts 5", "  src/routes.test.ts 90", "  src/routes.ts 120"].join("\n");
const CORE_FILES = [
  CORE,
  "  src/book.test.ts 75",
  "  src/book.ts 60",
  "  src/index.ts 4",
  "  src/shelf.ts 200",
].join("\n");

/** A map that was cut to a size: what it says was left out, and the modules as they are listed. */
function cut(maxChars: number, left: { files: number; modules: number }, ...modules: string[]): string {
  const notice = `Cut to fit in ${maxChars} characters. The names that files export are not given. Modules listed without their files: ${left.files}. Modules not listed: ${left.modules}.`;
  return [LEGEND, notice, ...modules].join("\n");
}

/** The size that a text made for it fills to the last character. */
function filledBy(textAt: (maxChars: number) => string): number {
  for (let maxChars = 0; maxChars < 10_000; maxChars += 1) {
    if (textAt(maxChars).length === maxChars) return maxChars;
  }
  throw new Error("No size is filled exactly by this text.");
}

/** The size that a cut map of these modules fills to the last character. */
function exactly(left: { files: number; modules: number }, ...modules: string[]): number {
  return filledBy((maxChars) => cut(maxChars, left, ...modules));
}

/** The notice of a cut map alone, for these modules when none of them is listed. */
function noticeAt(maxChars: number): string {
  return `Cut to fit in ${maxChars} characters. The names that files export are not given. Modules listed without their files: 0. Modules not listed: 4.`;
}

/** The sentence alone that the map was cut, and to what size. */
function briefAt(maxChars: number): string {
  return `Cut to fit in ${maxChars} characters.`;
}

describe("the map of a project that fits", () => {
  it("says what it is, and lists each module with its files, their lines and the names they export", () => {
    expect(mapText(project, 6_000)).toBe(WHOLE);
  });

  it("is whole when it fills the size to the last character", () => {
    expect(mapText(project, WHOLE.length)).toBe(WHOLE);
  });

  it("is one line for a project that holds nothing", () => {
    expect(mapText([], 6_000)).toBe(
      "Map of the project. Modules: 0. Files: 0. Lines: 0. A module is a package or a top folder. Each tracked file is listed with its number of lines, and with the names it exports when it is TypeScript or JavaScript.",
    );
  });
});

describe("the map of a project that does not fit", () => {
  it("loses the names that files export first, all of them, and says that it was cut", () => {
    const all = [TOP_FILES, DOCS_FILES, API_FILES, CORE_FILES];
    expect(mapText(project, WHOLE.length - 1)).toBe(cut(WHOLE.length - 1, { files: 0, modules: 0 }, ...all));

    const least = exactly({ files: 0, modules: 0 }, ...all);
    expect(mapText(project, least)).toBe(cut(least, { files: 0, modules: 0 }, ...all));
  });

  it("then loses lists of files, and keeps every module: the list of the module with the fewest lines goes first", () => {
    const all = exactly({ files: 0, modules: 0 }, TOP_FILES, DOCS_FILES, API_FILES, CORE_FILES);
    const withoutTheSmallest = [TOP, DOCS_FILES, API_FILES, CORE_FILES];
    expect(mapText(project, all - 1)).toBe(cut(all - 1, { files: 1, modules: 0 }, ...withoutTheSmallest));
  });

  it("gives the room to the modules with the most lines first, and to a smaller one what a larger one could not use", () => {
    // The largest fits and the second does not: the two after it still get what is left.
    const skipping = [TOP_FILES, DOCS_FILES, API, CORE_FILES];
    const least = exactly({ files: 1, modules: 0 }, ...skipping);
    expect(mapText(project, least)).toBe(cut(least, { files: 1, modules: 0 }, ...skipping));
    // One character less, and the smallest of them has no room left after the others.
    expect(mapText(project, least - 1)).toBe(
      cut(least - 1, { files: 2, modules: 0 }, TOP, DOCS_FILES, API, CORE_FILES),
    );
  });

  it("lists the files of the largest module alone when there is room for no more than that", () => {
    const onlyTheLargest = [TOP, DOCS, API, CORE_FILES];
    const least = exactly({ files: 3, modules: 0 }, ...onlyTheLargest);
    expect(mapText(project, least)).toBe(cut(least, { files: 3, modules: 0 }, ...onlyTheLargest));
    // Without room for it, the next by lines takes its place.
    expect(mapText(project, least - 1)).toBe(
      cut(least - 1, { files: 3, modules: 0 }, TOP, DOCS, API_FILES, CORE),
    );
  });

  it("gives the room to the first by name of two modules with as many lines", () => {
    const names = ["alphaBetaGamma", "deltaEpsilonZeta", "etaThetaIota", "kappaLambdaMu", "nuXiOmicron"];
    const twins: Module[] = [
      { name: "a/", files: [file("one.ts", 10, ...names)] },
      { name: "b/", files: [file("two.ts", 10, ...names)] },
    ];
    const legend = LEGEND.replace("Modules: 4. Files: 11. Lines: 676.", "Modules: 2. Files: 2. Lines: 20.");
    const wanted = (maxChars: number) =>
      [
        legend,
        `Cut to fit in ${maxChars} characters. The names that files export are not given. Modules listed without their files: 1. Modules not listed: 0.`,
        "a/ (files: 1, lines: 10)",
        "  one.ts 10",
        "b/ (files: 1, lines: 10)",
      ].join("\n");
    // A size of three digits, like the one that the text then turns out to have.
    const least = wanted(100).length;
    expect(mapText(twins, least)).toBe(wanted(least));
  });

  it("lists every module with nothing under it when no list of files fits", () => {
    const alone = [TOP, DOCS, API, CORE];
    const least = exactly({ files: 4, modules: 0 }, ...alone);
    expect(mapText(project, least)).toBe(cut(least, { files: 4, modules: 0 }, ...alone));
  });

  it("lists the first modules, as many as fit, when not even the modules alone fit, and counts the others", () => {
    const alone = exactly({ files: 4, modules: 0 }, TOP, DOCS, API, CORE);
    expect(mapText(project, alone - 1)).toBe(cut(alone - 1, { files: 3, modules: 1 }, TOP, DOCS, API));

    const two = exactly({ files: 2, modules: 2 }, TOP, DOCS);
    expect(mapText(project, two)).toBe(cut(two, { files: 2, modules: 2 }, TOP, DOCS));
    expect(mapText(project, two - 1)).toBe(cut(two - 1, { files: 1, modules: 3 }, TOP));
  });

  it("says only what was left out when the size has no room for the first line with it", () => {
    const none = { files: 0, modules: 4 };
    const both = exactly(none);
    expect(mapText(project, both)).toBe(cut(both, none));
    expect(mapText(project, both - 1)).toBe(noticeAt(both - 1));

    const alone = filledBy(noticeAt);
    expect(mapText(project, alone)).toBe(noticeAt(alone));
  });

  it("says only that it was cut, and to what size, when the size has no room for what was left out", () => {
    const alone = filledBy(noticeAt);
    expect(mapText(project, alone - 1)).toBe(briefAt(alone - 1));
    expect(mapText(project, 40)).toBe("Cut to fit in 40 characters.");

    const brief = filledBy(briefAt);
    expect(mapText(project, brief)).toBe(briefAt(brief));
    expect(mapText(project, brief - 1)).toBe("Cut.");
  });

  it("says it in one word at the smallest size that holds it, and is empty below, which is no map", () => {
    expect(mapText(project, 5)).toBe("Cut.");
    expect(mapText(project, 4)).toBe("Cut.");
    expect(mapText(project, 3)).toBe("");
    expect(mapText(project, 0)).toBe("");
  });

  it("is empty or says that it was cut at every size that the whole map does not fit in", () => {
    for (let maxChars = 0; maxChars < WHOLE.length; maxChars += 1) {
      const text = mapText(project, maxChars);
      if (text !== "") expect(text).toMatch(/\bcut\b/i);
      expect(text.length).toBeLessThanOrEqual(maxChars);
    }
  });

  it("is never longer than the size it was asked for, whatever the size", () => {
    for (let maxChars = 0; maxChars <= WHOLE.length; maxChars += 1) {
      expect(mapText(project, maxChars).length).toBeLessThanOrEqual(maxChars);
    }
  });
});
