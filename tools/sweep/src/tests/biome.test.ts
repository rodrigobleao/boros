import { afterAll, describe, expect, it } from "vitest";
import { formatFilesWithBiome, functionsOverTheLimitOfLines } from "../biome.ts";
import { writeFixtureRepository } from "../testing/fixture-repository.ts";

const SKIPPED_BY_BIOME = "packages/a/src/skipped.ts";

const fixture = writeFixtureRepository({
  "biome.json": JSON.stringify({ files: { includes: ["**", `!${SKIPPED_BY_BIOME}`] } }),
  "packages/a/src/broken.ts": "export const one = (;\n",
  "packages/a/src/loose.ts": "export const one   =  1\n",
  [SKIPPED_BY_BIOME]: "export const one   =  1\n",
});
afterAll(() => fixture.remove());

describe("formatting the files a sweep changed", () => {
  it("writes them in the form of the repository", () => {
    formatFilesWithBiome(fixture.root, ["packages/a/src/loose.ts"]);

    expect(fixture.read("packages/a/src/loose.ts")).toBe("export const one = 1;\n");
  });

  it("fails, saying so, when a file cannot be formatted", () => {
    expect(() => formatFilesWithBiome(fixture.root, ["packages/a/src/broken.ts"])).toThrow(
      /^Biome could not format the files: /,
    );
  });

  it("leaves alone, and does not fail on, a file that the configuration of Biome leaves out", () => {
    formatFilesWithBiome(fixture.root, [SKIPPED_BY_BIOME]);

    expect(fixture.read(SKIPPED_BY_BIOME)).toBe("export const one   =  1\n");
  });

  it("does nothing when no file changed", () => {
    expect(() => formatFilesWithBiome(fixture.root, [])).not.toThrow();
    expect(functionsOverTheLimitOfLines(fixture.root, [])).toEqual([]);
  });
});

describe("the functions over the limit of lines", () => {
  it("are each told, however many there are", () => {
    const body = Array.from({ length: 41 }, (_, line) => `  const value${line} = ${line};`).join("\n");
    const names = Array.from({ length: 21 }, (_, index) => `buildValues${index}`);
    const many = writeFixtureRepository({
      "packages/a/src/many.ts": names.map((name) => `export function ${name}() {\n${body}\n}\n`).join(""),
    });
    try {
      const places = functionsOverTheLimitOfLines(many.root, ["packages/a/src/many.ts"]);

      expect(places).toHaveLength(21);
      expect(places.at(-1)).toBe("packages/a/src/many.ts:861");
    } finally {
      many.remove();
    }
  });

  it("are none in a file that does not parse, whose error is no function", () => {
    expect(functionsOverTheLimitOfLines(fixture.root, ["packages/a/src/broken.ts"])).toEqual([]);
  });
});
