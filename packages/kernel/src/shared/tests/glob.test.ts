import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { matchesAny, matchesGlob } from "../glob.ts";

const name = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);
const path = fc.array(name, { minLength: 1, maxLength: 5 }).map((parts) => parts.join("/"));

const readSpeciallyByExpressions = fc.constantFrom(
  ".",
  "+",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  "^",
  "$",
  "|",
  "\\",
);
const nameCharacter = fc.oneof(
  { arbitrary: fc.constant("."), weight: 2 },
  { arbitrary: readSpeciallyByExpressions, weight: 2 },
  { arbitrary: fc.constantFrom("a", "Z", "0", "-", "_", " "), weight: 1 },
);
const literalName = fc.array(nameCharacter, { minLength: 1, maxLength: 8 }).map((chars) => chars.join(""));
const literalPattern = fc.array(literalName, { minLength: 1, maxLength: 3 }).map((names) => names.join("/"));

type Edit =
  | { readonly kind: "same" }
  | { readonly kind: "changed"; readonly at: number; readonly to: string }
  | { readonly kind: "character_before" | "character_after"; readonly added: string }
  | { readonly kind: "folder_before" | "folder_after"; readonly added: string };

const edit: fc.Arbitrary<Edit> = fc.oneof(
  fc.constant({ kind: "same" } as const),
  fc.record({ kind: fc.constant("changed" as const), at: fc.nat(), to: nameCharacter }),
  fc.record({
    kind: fc.constantFrom("character_before" as const, "character_after" as const),
    added: nameCharacter,
  }),
  fc.record({ kind: fc.constantFrom("folder_before" as const, "folder_after" as const), added: literalName }),
);

function editPathFromPattern(pattern: string, change: Edit): string {
  switch (change.kind) {
    case "same":
      return pattern;
    case "changed": {
      const index = change.at % pattern.length;
      return `${pattern.slice(0, index)}${change.to}${pattern.slice(index + 1)}`;
    }
    case "character_before":
      return `${change.added}${pattern}`;
    case "character_after":
      return `${pattern}${change.added}`;
    case "folder_before":
      return `${change.added}/${pattern}`;
    case "folder_after":
      return `${pattern}/${change.added}`;
  }
}

function isPatternOrNameInFolder(pattern: string, candidate: string): boolean {
  if (candidate === pattern) return true;
  return !pattern.includes("/") && candidate.endsWith(`/${pattern}`);
}

describe("a pattern of paths", () => {
  it.each([
    ["docs/**", "docs/adr/0001.md", true],
    ["docs/**", "docs", false],
    ["docs/**", "src/docs/a.md", false],
    ["**/*.md", "README.md", true],
    ["**/*.md", "a/b/c.md", true],
    ["*.md", "a/b/c.md", true],
    ["*.md", "c.mdx", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false],
    ["**/migrations/**", "apps/api/migrations/0001.sql", true],
    [".github/workflows/*.yml", ".github/workflows/ci.yml", true],
    [".github/workflows/*.yml", "x.github/workflows/ci.yml", false],
    ["package.json", "packages/cli/package.json", true],
    ["a?c.txt", "abc.txt", true],
    ["a?c.txt", "a/c.txt", false],
    ["a.b+c", "a.b+c", true],
    ["a.b+c", "aXb+c", false],
  ])("%s against %s is %s", (pattern, candidate, expected) => {
    expect(matchesGlob(pattern, candidate)).toBe(expected);
  });

  it("matches itself when it has no wildcard", async () => {
    await fc.assert(fc.property(path, (candidate) => matchesGlob(candidate, candidate)));
  });

  it("matches only itself when it has no wildcard, or a file of that name in any folder when it has no slash", async () => {
    await fc.assert(
      fc.property(literalPattern, edit, (pattern, change) => {
        const candidate = editPathFromPattern(pattern, change);
        expect(matchesGlob(pattern, candidate)).toBe(isPatternOrNameInFolder(pattern, candidate));
      }),
    );
  });

  it("matches everything under a folder with two stars, and nothing beside it", async () => {
    await fc.assert(
      fc.property(name, path, (folder, rest) => {
        expect(matchesGlob(`${folder}/**`, `${folder}/${rest}`)).toBe(true);
        expect(matchesGlob(`${folder}/**`, `${folder}x/${rest}`)).toBe(false);
      }),
    );
  });

  it("never lets one star cross into another folder", async () => {
    await fc.assert(
      fc.property(name, name, name, (folder, deeper, file) => {
        expect(matchesGlob(`${folder}/*`, `${folder}/${deeper}/${file}`)).toBe(false);
      }),
    );
  });

  it("is matched by a list when any of its patterns matches", () => {
    expect(matchesAny(["docs/**", "*.md"], "README.md")).toBe(true);
    expect(matchesAny(["docs/**", "*.md"], "src/a.ts")).toBe(false);
    expect(matchesAny([], "src/a.ts")).toBe(false);
  });
});
