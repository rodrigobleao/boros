import { afterEach, describe, expect, it } from "vitest";
import { sweepWithTableOfNames } from "../apply.ts";
import { type FixtureRepository, writeFixtureRepository } from "../testing/fixture-repository.ts";

const fixtures: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.remove();
});

function fixtureOf(textOfEachPath: Record<string, string>): FixtureRepository {
  const fixture = writeFixtureRepository(textOfEachPath);
  fixtures.push(fixture);
  return fixture;
}

describe("the files a sweep reaches", () => {
  const file = "packages/a/src/one.ts";

  it("are those git does not track yet, and not those it ignores", () => {
    const fixture = fixtureOf({ ".gitignore": "ignored/\n", [file]: "export function clip() {}\n" });
    const use = 'import { clip } from "../packages/a/src/one.ts";\n\nclip();\n';
    fixture.write("added/use.ts", use);
    fixture.write("ignored/use.ts", use);

    expect(
      sweepWithTableOfNames(fixture.root, {
        prefixes: ["packages/"],
        rows: [{ file, name: "clip", to: "cutText" }],
      }),
    ).toEqual({ kind: "swept", paths: ["added/use.ts", "packages/a/src/one.ts"] });
    expect(fixture.read("added/use.ts")).toBe(
      'import { cutText } from "../packages/a/src/one.ts";\n\ncutText();\n',
    );
    expect(fixture.read("ignored/use.ts")).toBe(use);
  });

  it("are every file of TypeScript, whatever its ending", () => {
    const use = 'import { clip } from "../../a/src/one.ts";\n\nexport const shown = clip();\n';
    const fixture = fixtureOf({
      [file]: "export function clip() {}\n",
      "packages/b/src/view.tsx": use,
      "packages/b/src/old.cts": use,
    });

    expect(
      sweepWithTableOfNames(fixture.root, {
        prefixes: ["packages/a/"],
        rows: [{ file, name: "clip", to: "cutText" }],
      }),
    ).toEqual({ kind: "swept", paths: [file, "packages/b/src/old.cts", "packages/b/src/view.tsx"] });
    expect(fixture.read("packages/b/src/view.tsx")).toBe(use.replaceAll("clip", "cutText"));
  });

  it("are read with the options of the repository, which know no names of a browser", () => {
    const fixture = fixtureOf({ [file]: "function close() {}\nclose();\n" });

    expect(
      sweepWithTableOfNames(fixture.root, {
        prefixes: ["packages/"],
        rows: [{ file, name: "close", to: "shutGate" }],
      }),
    ).toEqual({ kind: "swept", paths: [file] });
    expect(fixture.read(file)).toBe("function shutGate() {}\nshutGate();\n");
  });

  it("are renamed where the name is that of a type alias", () => {
    const fixture = fixtureOf({ [file]: "type Gate = number;\nexport const width: Gate = 1;\n" });

    expect(
      sweepWithTableOfNames(fixture.root, {
        prefixes: ["packages/"],
        rows: [{ file, name: "Gate", to: "WidthOfGate" }],
      }),
    ).toEqual({ kind: "swept", paths: [file] });
    expect(fixture.read(file)).toBe("type WidthOfGate = number;\nexport const width: WidthOfGate = 1;\n");
  });

  it("are renamed where the name stands after a letter written in more than one byte", () => {
    const fixture = fixtureOf({ [file]: 'export const label = "é";\nexport function clip() {}\n' });

    sweepWithTableOfNames(fixture.root, {
      prefixes: ["packages/"],
      rows: [{ file, name: "clip", to: "cutText" }],
    });

    expect(fixture.read(file)).toBe('export const label = "é";\nexport function cutText() {}\n');
  });

  it("are renamed each, when the name stands at the same place in two files", () => {
    const use = "packages/b/src/use.ts";
    const fixture = fixtureOf({
      [file]: "export const clip = 1;\nexport const ab = 2;\n",
      [use]: 'import { ab, clip } from "../../a/src/one.ts";\n\nexport const both = ab + clip;\n',
    });

    sweepWithTableOfNames(fixture.root, {
      prefixes: ["packages/"],
      rows: [{ file, name: "clip", to: "cutText" }],
    });

    expect(fixture.read(file)).toBe("export const cutText = 1;\nexport const ab = 2;\n");
    expect(fixture.read(use)).toBe(
      'import { ab, cutText } from "../../a/src/one.ts";\n\nexport const both = ab + cutText;\n',
    );
  });

  it("are the modules of TypeScript too, and the files of JavaScript whose comments it takes out", () => {
    const fixture = fixtureOf({
      "packages/a/src/one.ts": "export function clip(text: string): string {\n  return text;\n}\n",
      "packages/b/src/two.mts":
        'import { clip } from "../../a/src/one.ts";\n\nexport const shown = clip("a");\n',
      "packages/b/src/three.mjs": "// a comment of JavaScript\nexport const three = 3;\n",
    });
    const table = {
      prefixes: ["packages/b/"],
      rows: [{ file: "packages/a/src/one.ts", name: "clip", to: "cutText" }],
    };

    expect(sweepWithTableOfNames(fixture.root, table)).toEqual({
      kind: "swept",
      paths: ["packages/a/src/one.ts", "packages/b/src/three.mjs", "packages/b/src/two.mts"],
    });
    expect(fixture.read("packages/b/src/two.mts")).toBe(
      'import { cutText } from "../../a/src/one.ts";\n\nexport const shown = cutText("a");\n',
    );
    expect(fixture.read("packages/b/src/three.mjs")).toBe("export const three = 3;\n");
  });
});
