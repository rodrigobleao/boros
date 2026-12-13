import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { areaFile, GENERAL_LESSONS_FILE, lessonItems, repeatedLessons } from "./lesson-areas";
import { checkMigration, defaultRules, lessonFiles, migrateLessons } from "./lesson-areas-migrate";

const root = join(import.meta.dirname, "../../../..");
const LEGACY = ".claude/rules/lessons.md";

describe("the one-time move of lessons.md into area files", () => {
  const rules = { general: [], areas: [{ name: "db", paths: ["src/db/**"], words: ["migration"] }] };
  const legacy = [
    "# Lessons learned",
    "",
    "- Each migration is its own numbered file under src/db/migrations, listed in the registry (APP-1)",
    "- Be brief (APP-2)",
    "- Be brief (APP-3)",
    "- Each migration is its own numbered file under src/db/migrations, listed in the registry too (APP-4)",
    "",
  ].join("\n");

  function checkout(): string {
    const dir = tempDir("lessons-migrate");
    mkdirSync(join(dir, ".claude/rules"), { recursive: true });
    writeFileSync(join(dir, LEGACY), legacy);
    return dir;
  }

  it("moves every lesson into its area file, deletes the old file and lists the repeats it dropped", () => {
    const dir = checkout();
    const { moved, dropped } = migrateLessons(dir, rules);
    expect(moved).toBe(2);
    expect(dropped).toEqual([
      "Be brief (APP-3)",
      "Each migration is its own numbered file under src/db/migrations, listed in the registry too (APP-4)",
    ]);
    expect(existsSync(join(dir, LEGACY))).toBe(false);
    expect(lessonItems(readFileSync(join(dir, areaFile("db")), "utf8"))).toEqual([
      "Each migration is its own numbered file under src/db/migrations, listed in the registry (APP-1)",
    ]);
    expect(lessonItems(readFileSync(join(dir, GENERAL_LESSONS_FILE), "utf8"))).toEqual(["Be brief (APP-2)"]);
  });

  it("checks every lesson of the old file is present exactly once, naming the line a dropped repeat is kept as", () => {
    const dir = checkout();
    migrateLessons(dir, rules);
    const { problems, dropped } = checkMigration(legacy, lessonFiles(dir));
    expect(problems).toEqual([]);
    expect(dropped).toEqual([
      {
        item: "Each migration is its own numbered file under src/db/migrations, listed in the registry too (APP-4)",
        keptAs:
          "Each migration is its own numbered file under src/db/migrations, listed in the registry (APP-1)",
      },
    ]);
  });

  it("reports a lesson missing or present twice", () => {
    const files = new Map([
      [
        areaFile("db"),
        "- Each migration is its own numbered file under src/db/migrations, listed in the registry (APP-1)\n- Be brief (APP-2)\n",
      ],
      [GENERAL_LESSONS_FILE, "- be brief. (APP-9)\n"],
    ]);
    expect(checkMigration(`${legacy}- Never push to main (APP-5)\n`, files).problems).toEqual([
      "present 2 times: Be brief (APP-2)",
      "missing: Never push to main (APP-5)",
    ]);
  });

  it("adds nothing when run again", () => {
    const dir = checkout();
    migrateLessons(dir, rules);
    const before = lessonFiles(dir);
    writeFileSync(join(dir, LEGACY), legacy);
    migrateLessons(dir, rules);
    expect(lessonFiles(dir)).toEqual(before);
  });
});

describe("this repository's lessons", () => {
  it("live in area files only, each lesson once", () => {
    expect(existsSync(join(root, LEGACY))).toBe(false);
    const files = lessonFiles(root);
    expect(files.has(GENERAL_LESSONS_FILE)).toBe(true);
    expect(repeatedLessons(files)).toEqual([]);
  });

  it("have an area file for each area of the defaults, with the area's paths", () => {
    const files = lessonFiles(root);
    for (const area of defaultRules(join(root, "brain"), "boros").areas) {
      const content = files.get(areaFile(area.name)) ?? "";
      const paths = content.match(/^---\npaths:\n((?: {2}- .*\n)+)---\n/)?.[1] ?? "";
      expect(paths, area.name).toBe(area.paths.map((p) => `  - ${JSON.stringify(p)}\n`).join(""));
    }
  });
});
