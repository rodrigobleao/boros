import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { matchesAny, matchesGlob } from "./glob.ts";

const name = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);
const path = fc.array(name, { minLength: 1, maxLength: 5 }).map((parts) => parts.join("/"));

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
