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

const lineBreak = fc.constantFrom("\n", "\r", "\u2028", "\u2029", "\u0085", "\u000b", "\u000c");
const controlCharacter = fc.integer({ min: 0x01, max: 0x1f }).map((code) => String.fromCharCode(code));
const anyCharacter = fc.string({ unit: "binary", minLength: 1, maxLength: 1 });
const characterOfGitName = fc
  .oneof(
    { arbitrary: lineBreak, weight: 3 },
    { arbitrary: controlCharacter, weight: 2 },
    { arbitrary: anyCharacter, weight: 2 },
    { arbitrary: fc.constantFrom("a", "b", "."), weight: 1 },
  )
  .filter((character) => character !== "/" && character !== "\u0000");
const gitName = fc.array(characterOfGitName, { minLength: 1, maxLength: 5 }).map((chars) => chars.join(""));
const gitPath = fc.array(gitName, { minLength: 1, maxLength: 4 }).map((names) => names.join("/"));

const isWithoutWildcard = (text: string) => !text.includes("*") && !text.includes("?");
const plainGitFolder = fc
  .array(gitName, { minLength: 1, maxLength: 2 })
  .map((names) => names.join("/"))
  .filter(isWithoutWildcard);
const characterOfPattern = fc
  .oneof({ arbitrary: characterOfGitName, weight: 3 }, { arbitrary: fc.constant("\u0000"), weight: 1 })
  .filter(isWithoutWildcard);
const literalText = fc.array(characterOfPattern, { maxLength: 3 }).map((chars) => chars.join(""));

describe("a pattern against a path of any characters that git allows", () => {
  it.each([
    ["docs/**", "docs/a\nb.md", true],
    ["docs/**", "docs/a\rb/c\u2028d/e\u2029.md", true],
    ["docs/**", "docs\n/a.md", false],
    ["docs/**", "\ndocs/a.md", false],
    ["**/secrets/**", "a\nb/secrets/key", true],
    ["**/secrets/**", "secrets/a\u2028", true],
    ["**/secrets/**", "a\nsecrets/key", false],
    ["*.pem", "a\nb/c\rd.pem", true],
    ["*.pem", "a.pem\n", false],
    ["src/a?c", "src/a\nc", true],
    ["src/a\u0001c", "src/a\u0001c", true],
    ["src/a\u0001c", "src/abc", false],
    ["src/a\u0001c", "src/a/b/c", false],
    ["src/a\u0000c", "src/ac", false],
    ["src/a\u0000c", "src/a/b/c", false],
    ["src/\u0001/**", "src/deep/a.ts", false],
    ["src/\u0001/**", "src/\u0001/a.ts", true],
  ])("%j against %j is %s", (pattern, candidate, expected) => {
    expect(matchesGlob(pattern, candidate)).toBe(expected);
  });

  it("matches whatever lies under a folder, at any depth, by the folder and two stars", async () => {
    await fc.assert(
      fc.property(gitPath, gitPath, (folder, rest) => {
        expect(matchesGlob(`${folder}/**`, `${folder}/${rest}`)).toBe(true);
      }),
    );
  });

  it("matches whatever lies under a folder, inside others or not, by two stars on both sides of it", async () => {
    await fc.assert(
      fc.property(gitPath, gitPath, gitPath, (outer, folder, rest) => {
        expect(matchesGlob(`**/${folder}/**`, `${folder}/${rest}`)).toBe(true);
        expect(matchesGlob(`**/${folder}/**`, `${outer}/${folder}/${rest}`)).toBe(true);
      }),
    );
  });

  it("matches a path beside a folder only when that path lies under the folder too", async () => {
    const beside = fc.tuple(fc.constantFrom("", "/"), gitName, fc.constantFrom("", "/"));
    await fc.assert(
      fc.property(plainGitFolder, beside, gitPath, (folder, [before, added, after], rest) => {
        for (const candidate of [
          `${added}${before}${folder}/${rest}`,
          `${folder}${after}${added}/${rest}`,
          rest,
        ]) {
          expect(matchesGlob(`${folder}/**`, candidate)).toBe(candidate.startsWith(`${folder}/`));
          expect(matchesGlob(`**/${folder}/**`, candidate)).toBe(`/${candidate}`.includes(`/${folder}/`));
        }
      }),
    );
  });

  it("takes a character that is no wildcard for itself and nothing else, also one that git does not allow", async () => {
    const inItsPlace = fc.oneof(characterOfPattern, fc.constant(""), gitPath);
    await fc.assert(
      fc.property(literalText, characterOfPattern, literalText, inItsPlace, (before, own, after, other) => {
        const pattern = `src/${before}${own}${after}`;
        expect(matchesGlob(pattern, pattern)).toBe(true);
        expect(matchesGlob(pattern, `src/${before}${other}${after}`)).toBe(other === own);
      }),
    );
  });
});
