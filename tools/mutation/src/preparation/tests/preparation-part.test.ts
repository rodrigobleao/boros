import { describe, expect, it } from "vitest";
import type { Test } from "../../runs/outcome.ts";
import { AT_ROOT } from "../../runs/tests.ts";
import { testsOfPart } from "../preparation-part.ts";

function testsNamed(...names: readonly string[]): Test[] {
  return names.map((name) => ({ file: `src/${name}.test.ts`, inPackage: "", runner: AT_ROOT }));
}

function dealInto(count: number, tests: readonly Test[]): Test[][] {
  return Array.from({ length: count }, (_, place) => testsOfPart(tests, { index: place + 1, count }));
}

describe("the test files of each part", () => {
  it("are dealt in turn from the ordered list, so that neighbours go to different parts", () => {
    const tests = testsNamed("a", "b", "c", "d", "e", "f", "g");
    expect(dealInto(3, tests)).toEqual([
      testsNamed("a", "d", "g"),
      testsNamed("b", "e"),
      testsNamed("c", "f"),
    ]);
    expect(dealInto(1, tests)).toEqual([tests]);
  });

  it("are none in the parts that are left when there are more parts than files", () => {
    expect(dealInto(4, testsNamed("a", "b"))).toEqual([testsNamed("a"), testsNamed("b"), [], []]);
  });

  it("are each in exactly one part, for any number of files and of parts", () => {
    const names = Array.from({ length: 9 }, (_, place) => `file-${place}`);
    for (let files = 0; files <= names.length; files += 1) {
      const tests = testsNamed(...names.slice(0, files));
      for (let count = 1; count <= names.length + 3; count += 1) {
        const dealt = dealInto(count, tests)
          .flat()
          .map(({ file }) => file);
        expect(dealt.sort(), `${files} files in ${count} parts`).toEqual(tests.map(({ file }) => file));
      }
    }
  });
});
