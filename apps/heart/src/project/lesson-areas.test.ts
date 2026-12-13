import { describe, expect, it } from "vitest";
import {
  type AreaRules,
  appendItems,
  areaFile,
  classifyLesson,
  foldLegacy,
  GENERAL_LESSONS_FILE,
  placeItems,
  repeatedLessons,
} from "./lesson-areas";

const RULES: AreaRules = {
  general: ["pnpm"],
  areas: [
    { name: "db", paths: ["src/db/**"], words: ["migration", "sqlite"] },
    { name: "ui", paths: ["apps/ui/**"], words: ["component", "migration"] },
  ],
};

describe("classifying a lesson by area", () => {
  it("puts a lesson naming a path under an area's paths in that area", () => {
    expect(classifyLesson("Never import src/db/pool.ts from a worker", RULES)).toBe("db");
  });

  it("puts a lesson holding an area's words in that area, whatever the case", () => {
    expect(classifyLesson("A Component must not read the window", RULES)).toBe("ui");
  });

  it("gives a tie to the first area", () => {
    expect(classifyLesson("Each migration is its own file", RULES)).toBe("db");
  });

  it("lets a path outweigh a word of another area", () => {
    expect(classifyLesson("A migration of apps/ui/src/store.ts keeps old keys", RULES)).toBe("ui");
  });

  it("keeps a lesson that matches no area in the general file", () => {
    expect(classifyLesson("Write commit summaries in the imperative", RULES)).toBeNull();
  });

  it("keeps a lesson naming a general word in the general file, whatever area it matches", () => {
    expect(classifyLesson("Run pnpm install before a sqlite migration test", RULES)).toBeNull();
  });

  it("matches words as whole words only", () => {
    expect(classifyLesson("Mind the migration-free path", { general: [], areas: RULES.areas })).toBe("db");
    expect(classifyLesson("Use sqlite3 bindings", { general: [], areas: RULES.areas })).toBeNull();
  });
});

describe("writing lessons into area files", () => {
  it("starts an area file with its paths frontmatter and the general file without one", () => {
    const files = new Map<string, string>();
    const placed = placeItems(files, ["Each migration is its own file (APP-1)", "Be brief (APP-2)"], RULES);
    expect(placed).toEqual([
      { item: "Each migration is its own file (APP-1)", file: areaFile("db") },
      { item: "Be brief (APP-2)", file: GENERAL_LESSONS_FILE },
    ]);
    expect(files.get(areaFile("db"))).toMatch(
      /^---\npaths:\n {2}- "src\/db\/\*\*"\n---\n\n# Lessons learned: db\n[\s\S]*\n\n- Each migration is its own file \(APP-1\)\n$/,
    );
    expect(files.get(GENERAL_LESSONS_FILE)).toMatch(/^# Lessons learned\n[\s\S]*\n\n- Be brief \(APP-2\)\n$/);
  });

  it("appends to an existing file after its last lesson", () => {
    expect(appendItems("# L\n\n- one (A-1)\n", null, ["two (A-2)"])).toBe(
      "# L\n\n- one (A-1)\n- two (A-2)\n",
    );
  });
});

describe("moving the legacy file into area files", () => {
  it("moves every lesson once, by area, and lists the repeats it dropped", () => {
    const files = new Map([[areaFile("db"), "# db\n\n- Each migration is its own file (APP-1)\n"]]);
    const legacy = [
      "# Lessons",
      "",
      "- each migration is its own file. (APP-7)",
      "- A component must not read the window object while rendering on the server side (APP-2)",
      "- Be brief (APP-3)",
      "- Be brief (APP-4)",
      "- A component must not ever read the window object while rendering on the server side (APP-5)",
    ].join("\n");
    const { moved, dropped } = foldLegacy(legacy, files, RULES);
    expect(moved.map((m) => [m.item, m.file])).toEqual([
      [
        "A component must not read the window object while rendering on the server side (APP-2)",
        areaFile("ui"),
      ],
      ["Be brief (APP-3)", GENERAL_LESSONS_FILE],
    ]);
    expect(dropped).toEqual([
      "each migration is its own file. (APP-7)",
      "Be brief (APP-4)",
      "A component must not ever read the window object while rendering on the server side (APP-5)",
    ]);
    expect(repeatedLessons(files)).toEqual([]);
  });

  it("finds a lesson present in two files", () => {
    const files = new Map([
      [areaFile("db"), "- Be brief (APP-1)\n"],
      [GENERAL_LESSONS_FILE, "- be brief. (APP-2)\n"],
    ]);
    expect(repeatedLessons(files)).toHaveLength(1);
  });
});
