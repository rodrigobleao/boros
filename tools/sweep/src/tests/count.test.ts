import { afterAll, describe, expect, it } from "vitest";
import { countForSweep, describeCountForSweep } from "../count.ts";
import { writeFixtureRepository } from "../testing/fixture-repository.ts";

function writeFunctionOfLines(name: string, lines: number): string {
  const body = Array.from({ length: lines }, (_, index) => `  const value${index} = ${index};`);
  return [`export function ${name}() {`, ...body, "}", ""].join("\n");
}

const fixture = writeFixtureRepository({
  "packages/a/src/long.ts": `// a comment\n${writeFunctionOfLines("buildManyValues", 41)}`,
  "packages/a/src/short.ts": `/* one */ /* two */\n${writeFunctionOfLines("clip", 38)}`,
  "packages/a/src/long.test.ts": writeFunctionOfLines("buildCases", 41),
  "packages/b/src/other.ts": "// not counted\nexport function get() {}\n",
});
afterAll(() => fixture.remove());

describe("the count before a sweep", () => {
  it("tells the comments, the names the check refuses and the functions over the limit, of the files of the prefixes", () => {
    const count = countForSweep(fixture.root, ["packages/a/"]);

    expect(count.files).toBe(3);
    expect(count.comments).toBe(3);
    expect(count.refusedNames.map((finding) => `${finding.where} ${finding.rule}`)).toEqual([
      "packages/a/src/short.ts:2 boros/function-name-one-word",
    ]);
    expect(count.longFunctions).toEqual(["packages/a/src/long.ts:2"]);
  });

  it("says each of them on a line", () => {
    expect(
      describeCountForSweep(countForSweep(fixture.root, ["packages/a/src/short.ts", "packages/b/"])),
    ).toBe(
      [
        "Files: 2",
        "Comments to take out: 3",
        "Names the check refuses: 2",
        "  packages/a/src/short.ts:2  boros/function-name-one-word",
        "  packages/b/src/other.ts:2  boros/function-name-says-nothing",
        "Functions over the limit of lines: 0",
        "",
      ].join("\n"),
    );
  });

  it("says each function over the limit on a line of its own", () => {
    expect(describeCountForSweep(countForSweep(fixture.root, ["packages/a/src/long.ts"]))).toBe(
      [
        "Files: 1",
        "Comments to take out: 1",
        "Names the check refuses: 0",
        "Functions over the limit of lines: 1",
        "  packages/a/src/long.ts:2",
        "",
      ].join("\n"),
    );
  });

  it("finds twins and names taken twice among the files it counts", () => {
    const twins = writeFixtureRepository({
      "packages/a/src/one.ts": "export function openGate() {\n  return 1;\n}\n",
      "packages/a/src/two.ts": "export function openGate() {\n  return 1;\n}\n",
    });
    try {
      expect(countForSweep(twins.root, ["packages/a/"]).refusedNames.map((finding) => finding.rule)).toEqual([
        "boros/function-name-taken",
        "boros/function-name-taken",
        "boros/function-body-taken",
        "boros/function-body-taken",
      ]);
    } finally {
      twins.remove();
    }
  });

  it("counts nothing under a prefix that holds no file", () => {
    expect(countForSweep(fixture.root, ["packages/c/"])).toEqual({
      files: 0,
      comments: 0,
      refusedNames: [],
      longFunctions: [],
    });
  });
});
