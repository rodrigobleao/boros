import { execFileSync } from "node:child_process";
import type { RowOfTable, TableOfNames } from "@boros/mutation/proof/table.ts";
import { afterEach, describe, expect, it } from "vitest";
import { sweepWithTableOfNames } from "../apply.ts";
import { differencesBeyondTable } from "../proof.ts";
import { type FixtureRepository, writeFixtureRepository } from "../testing/fixture-repository.ts";
import { TABLE_OF_PACKAGE, TEXT_AFTER_SWEEP, TEXT_BEFORE_SWEEP } from "../testing/package-to-sweep.ts";

const TEXT_FILE = "packages/a/src/text.ts";
const USE_FILE = "packages/b/src/use.ts";

const fixtures: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.remove();
});

function sweptFixture(): FixtureRepository {
  const fixture = writeFixtureRepository(TEXT_BEFORE_SWEEP);
  fixtures.push(fixture);
  sweepWithTableOfNames(fixture.root, TABLE_OF_PACKAGE);
  return fixture;
}

function sweptFixtureOf(
  text: string,
  row: RowOfTable,
): Readonly<{ fixture: FixtureRepository; table: TableOfNames }> {
  const fixture = writeFixtureRepository({ [TEXT_FILE]: text });
  fixtures.push(fixture);
  const table = { prefixes: ["packages/"], rows: [row] };
  sweepWithTableOfNames(fixture.root, table);
  return { fixture, table };
}

function differencesAfterChanging(path: string, from: string, to: string): string[] {
  const fixture = sweptFixture();
  const text = fixture.read(path);
  expect(text).toContain(from);
  fixture.write(path, text.replace(from, to));
  return differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD");
}

describe("the proof of a sweep", () => {
  it("holds when only names of the table changed and only comments left", () => {
    const fixture = sweptFixture();

    expect(fixture.read(TEXT_FILE)).toBe(TEXT_AFTER_SWEEP[TEXT_FILE]);
    expect(differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD")).toEqual([]);
  });

  it("holds for a table and its notes added under the folder of the tables", () => {
    const fixture = sweptFixture();
    fixture.write("tools/sweep/names/package-a.json", JSON.stringify(TABLE_OF_PACKAGE));

    expect(differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD")).toEqual([]);
  });

  it("holds with a file that git ignores", () => {
    const fixture = writeFixtureRepository({ ...TEXT_BEFORE_SWEEP, ".gitignore": "ignored/\n" });
    fixtures.push(fixture);
    sweepWithTableOfNames(fixture.root, TABLE_OF_PACKAGE);
    fixture.write("ignored/notes.ts", "export const notes = 1;\n");

    expect(differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD")).toEqual([]);
  });

  it("holds when the sweep expands a key of an assignment that has a default value", () => {
    const text =
      "export function openGate(source: { width?: number }) {\n  let width = 0;\n  ({ width = 1 } = source);\n  return width;\n}\n";
    const { fixture, table } = sweptFixtureOf(text, {
      file: TEXT_FILE,
      name: "width",
      within: "openGate",
      to: "widthOfGate",
    });

    expect(fixture.read(TEXT_FILE)).toContain("({ width: widthOfGate = 1 } = source);");
    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([]);
  });

  it("holds for a file of more than a mebibyte that a row names", () => {
    const values = Array.from({ length: 120_000 }, (_, index) => `  ${index},`).join("\n");
    const fixture = writeFixtureRepository({ [TEXT_FILE]: `export const values = [\n${values}\n];\n` });
    fixtures.push(fixture);
    const table = {
      prefixes: ["packages/"],
      rows: [{ file: TEXT_FILE, name: "values", to: "valuesOfGate" }],
    };

    expect(fixture.read(TEXT_FILE).length).toBeGreaterThan(1024 * 1024);
    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([]);
  });

  it("holds against the commit it is told", () => {
    const fixture = sweptFixture();

    expect(differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD~0")).toEqual([]);
  });
});

describe("the proof of a sweep refuses", () => {
  it("a text that changed with the name it holds, as a search and replace would change it", () => {
    expect(differencesAfterChanging(USE_FILE, '+ "clip"', '+ "cutTextToWidth"')).toEqual([
      "packages/b/src/use.ts:4: a value changed",
    ]);
  });

  it("a name that no row of the table renames", () => {
    expect(differencesAfterChanging(USE_FILE, 'cut("x", 1)', 'cutTextToWidth("x", 1)')).toEqual([
      "packages/b/src/use.ts:4: the name cut became cutTextToWidth, which no row of the table allows there",
    ]);
  });

  it("a field renamed by a row that renames a name of code of the same spelling", () => {
    expect(differencesAfterChanging(TEXT_FILE, "}.width > 0", "}.widthOfText > 0")).toEqual([
      "packages/a/src/text.ts:5: the name width became widthOfText, which no row of the table allows there",
    ]);
  });

  it("a key of an object renamed by a row that renames a name of code of the same spelling", () => {
    const { fixture, table } = sweptFixtureOf(
      "export function openGate(width: number) {\n  return { width: 1, size: width };\n}\n",
      { file: TEXT_FILE, name: "width", within: "openGate", to: "widthOfGate" },
    );
    expect(fixture.read(TEXT_FILE)).toContain("{ width: 1, size: widthOfGate }");
    fixture.write(TEXT_FILE, fixture.read(TEXT_FILE).replace("{ width: 1,", "{ widthOfGate: 1,"));

    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts:2: the name width became widthOfGate, which no row of the table allows there",
    ]);
  });

  it("a key of an object renamed with the value it was short for", () => {
    expect(differencesAfterChanging(TEXT_FILE, "{ width: widthOfText }", "{ widthOfText }")).toEqual([
      "packages/a/src/text.ts:5: the name width became widthOfText, which no row of the table allows there",
    ]);
  });

  it("a key of a binding renamed with the name it was short for", () => {
    expect(differencesAfterChanging(USE_FILE, "{ appendLine: append }", "{ appendLine }")).toEqual([
      "packages/b/src/use.ts:6: the name append became appendLine, which no row of the table allows there",
    ]);
  });

  it("an operator turned around, a statement more and a statement less", () => {
    expect(differencesAfterChanging(TEXT_FILE, "width > 0", "width >= 0")).toEqual([
      "packages/a/src/text.ts:5: a GreaterThanToken became a GreaterThanEqualsToken",
    ]);
    expect(
      differencesAfterChanging(
        USE_FILE,
        'port.appendLine("x");',
        'port.appendLine("x");\nport.appendLine("y");',
      ),
    ).toEqual(["packages/b/src/use.ts:1: a SourceFile gained or lost a part"]);
    expect(differencesAfterChanging(USE_FILE, 'port.appendLine("x");', "")).toEqual([
      "packages/b/src/use.ts:1: a SourceFile gained or lost a part",
    ]);
  });

  it("a default value that changed in a binding the sweep expanded", () => {
    const fixture = writeFixtureRepository({
      [TEXT_FILE]: "export function openGate({ width = 1 }: { width?: number }) {\n  return width;\n}\n",
    });
    fixtures.push(fixture);
    const table = {
      prefixes: ["packages/"],
      rows: [{ file: TEXT_FILE, name: "width", within: "openGate", to: "widthOfGate" }],
    };
    sweepWithTableOfNames(fixture.root, table);
    expect(fixture.read(TEXT_FILE)).toContain("{ width: widthOfGate = 1 }");
    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([]);

    fixture.write(TEXT_FILE, fixture.read(TEXT_FILE).replace("widthOfGate = 1", "widthOfGate = 2"));
    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts:1: a value changed",
    ]);
    fixture.write(TEXT_FILE, fixture.read(TEXT_FILE).replace("widthOfGate = 2", "widthOfGate"));
    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts:1: a default value changed",
    ]);
  });

  it.each([
    ["the key turned into a text", '{ "width": widthOfText }'],
    ["the value turned into a text", '{ width: "widthOfText" }'],
    ["another key for the same value", "{ height: width }"],
  ])("a key of an object that was short for its value, with %s", (_which, after) => {
    expect(differencesAfterChanging(TEXT_FILE, "{ width: widthOfText }", after)).toEqual([
      "packages/a/src/text.ts:5: a ShorthandPropertyAssignment became a PropertyAssignment",
    ]);
  });

  it("a key of a binding that was short for its name, given a key that no row allows", () => {
    expect(differencesAfterChanging(USE_FILE, "{ appendLine: append }", "{ size: append }")).toEqual([
      "packages/b/src/use.ts:6: a BindingElement gained or lost a part",
    ]);
  });

  it("a key of a binding that already had one, when the key changed to the name it held", () => {
    const { fixture, table } = sweptFixtureOf(
      "export function openGate({ size: width }: { size: number }) {\n  return width;\n}\n",
      { file: TEXT_FILE, name: "width", within: "openGate", to: "widthOfGate" },
    );
    expect(fixture.read(TEXT_FILE)).toContain("{ size: widthOfGate }");
    fixture.write(
      TEXT_FILE,
      fixture.read(TEXT_FILE).replace("{ size: widthOfGate }", "{ width: widthOfGate }"),
    );

    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts:1: the name size became width, which no row of the table allows there",
    ]);
  });

  it.each([
    [
      "the default left out",
      "{ width: widthOfGate }",
      "a ShorthandPropertyAssignment became a PropertyAssignment",
    ],
    [
      "the default compared and not given",
      "{ width: widthOfGate == 1 }",
      "a ShorthandPropertyAssignment became a PropertyAssignment",
    ],
    [
      "another name given the default",
      "{ width: otherWidth = 1 }",
      "a ShorthandPropertyAssignment became a PropertyAssignment",
    ],
    ["another default", "{ width: widthOfGate = 2 }", "a value changed"],
  ])("a key of an assignment that had a default value, with %s", (_which, after, difference) => {
    const { fixture, table } = sweptFixtureOf(
      "export function openGate(source: { width?: number }) {\n  let width = 0;\n  ({ width = 1 } = source);\n  return width;\n}\n",
      { file: TEXT_FILE, name: "width", within: "openGate", to: "widthOfGate" },
    );
    fixture.write(TEXT_FILE, fixture.read(TEXT_FILE).replace("{ width: widthOfGate = 1 }", after));

    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      `packages/a/src/text.ts:3: ${difference}`,
    ]);
  });

  it("a file moved, as a file deleted and a file added", () => {
    const fixture = writeFixtureRepository({ [TEXT_FILE]: "export const one = 1;\nexport const two = 2;\n" });
    fixtures.push(fixture);
    execFileSync("git", ["mv", TEXT_FILE, "packages/a/src/moved.ts"], { cwd: fixture.root });

    expect(differencesBeyondTable(fixture.root, { prefixes: ["packages/"], rows: [] }, "HEAD")).toEqual([
      "packages/a/src/moved.ts: a file was added or deleted",
      "packages/a/src/text.ts: a file was added or deleted",
    ]);
  });

  it("a file added or deleted, and a file that holds no code", () => {
    const fixture = sweptFixture();
    fixture.write("packages/a/src/new.ts", "export const one = 1;\n");
    fixture.write("tsconfig.base.json", "{}\n");

    expect(differencesBeyondTable(fixture.root, TABLE_OF_PACKAGE, "HEAD")).toEqual([
      "tsconfig.base.json: a file that holds no code changed",
      "packages/a/src/new.ts: a file was added or deleted",
    ]);
  });

  it("a row that names more than one declaration of a name of code before the sweep", () => {
    const fixture = writeFixtureRepository({
      [TEXT_FILE]: "var width = 1;\nvar width = 2;\nexport { width };\n",
    });
    fixtures.push(fixture);
    const table = { prefixes: ["packages/"], rows: [{ file: TEXT_FILE, name: "width", to: "widthOfGate" }] };

    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts: width to widthOfGate: the row names no one declaration of a name of code before the sweep",
    ]);
  });

  it("a row that names no declaration of a name of code before the sweep", () => {
    const fixture = sweptFixture();
    const table = {
      ...TABLE_OF_PACKAGE,
      rows: [...TABLE_OF_PACKAGE.rows, { file: TEXT_FILE, name: "size", within: "Port", to: "sizeOfPort" }],
    };

    expect(differencesBeyondTable(fixture.root, table, "HEAD")).toEqual([
      "packages/a/src/text.ts: size in Port to sizeOfPort: the row names no one declaration of a name of code before the sweep",
    ]);
  });
});
