import { afterAll, describe, expect, it } from "vitest";
import { formatFilesWithBiome, functionsOverTheLimitOfLines } from "./biome.ts";
import { writeFixtureRepository } from "./testing/fixture-repository.ts";

const fixture = writeFixtureRepository({
  "packages/a/src/broken.ts": "export const one = (;\n",
  "packages/a/src/loose.ts": "export const one   =  1\n",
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

  it("does nothing when no file changed", () => {
    expect(() => formatFilesWithBiome(fixture.root, [])).not.toThrow();
    expect(functionsOverTheLimitOfLines(fixture.root, [])).toEqual([]);
  });
});
