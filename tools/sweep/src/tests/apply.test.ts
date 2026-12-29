import type { RowOfTable } from "@boros/mutation/proof/table.ts";
import { afterEach, describe, expect, it } from "vitest";
import { sweepWithTableOfNames } from "../apply.ts";
import { type FixtureRepository, writeFixtureRepository } from "../testing/fixture-repository.ts";
import { TABLE_OF_PACKAGE, TEXT_AFTER_SWEEP, TEXT_BEFORE_SWEEP } from "../testing/package-to-sweep.ts";

const fixtures: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.remove();
});

function fixtureOf(textOfEachPath: Record<string, string>): FixtureRepository {
  const fixture = writeFixtureRepository(textOfEachPath);
  fixtures.push(fixture);
  return fixture;
}

function reasonsOfRefusal(
  textOfEachPath: Record<string, string>,
  rows: readonly RowOfTable[],
): readonly string[] {
  const fixture = fixtureOf(textOfEachPath);
  const outcome = sweepWithTableOfNames(fixture.root, { prefixes: ["packages/"], rows: [...rows] });
  for (const [path, text] of Object.entries(textOfEachPath)) expect(fixture.read(path)).toBe(text);
  return outcome.kind === "refused" ? outcome.reasons : [];
}

describe("a sweep with a table of names", () => {
  it("renames every use of each name, in other packages too, takes out the comments of its prefixes, and formats", () => {
    const fixture = fixtureOf(TEXT_BEFORE_SWEEP);

    expect(sweepWithTableOfNames(fixture.root, TABLE_OF_PACKAGE)).toEqual({
      kind: "swept",
      paths: ["packages/a/src/text.ts", "packages/b/src/use.ts"],
    });
    for (const [path, text] of Object.entries(TEXT_AFTER_SWEEP)) expect(fixture.read(path)).toBe(text);
  });

  it("changes nothing more when it runs a second time", () => {
    const fixture = fixtureOf(TEXT_BEFORE_SWEEP);
    sweepWithTableOfNames(fixture.root, TABLE_OF_PACKAGE);

    expect(sweepWithTableOfNames(fixture.root, TABLE_OF_PACKAGE)).toEqual({ kind: "swept", paths: [] });
    for (const [path, text] of Object.entries(TEXT_AFTER_SWEEP)) expect(fixture.read(path)).toBe(text);
  });

  it("takes out comments alone when the table renames nothing", () => {
    const fixture = fixtureOf({ "packages/a/src/one.ts": "// one\nexport const one = 1;\n" });

    expect(sweepWithTableOfNames(fixture.root, { prefixes: ["packages/a/"], rows: [] })).toEqual({
      kind: "swept",
      paths: ["packages/a/src/one.ts"],
    });
    expect(fixture.read("packages/a/src/one.ts")).toBe("export const one = 1;\n");
  });
});

describe("a row of the table that is refused, and leaves every file as it was", () => {
  const file = "packages/a/src/text.ts";

  it("renames a field, which a log, a client or a file may hold", () => {
    const text =
      'export const EventSchema = object({ streamId: "string" });\ndeclare function object(shape: object): unknown;\n';

    expect(
      reasonsOfRefusal({ [file]: text }, [
        { file, name: "streamId", within: "EventSchema", to: "idOfStream" },
      ]),
    ).toEqual([
      "packages/a/src/text.ts: streamId in EventSchema to idOfStream: a field may be written outside the code, in a log or a file: it is kept",
    ]);
  });

  it("renames a parameter that is also a field of its class", () => {
    const text = "export class Gate {\n  constructor(private readonly width: number) {}\n}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "width", within: "Gate", to: "widthOfGate" }]),
    ).toEqual([
      "packages/a/src/text.ts: width in Gate to widthOfGate: a field may be written outside the code, in a log or a file: it is kept",
    ]);
  });

  it("renames a method that some code reaches by a string", () => {
    const text = 'export const gate = { open() {} };\ngate["open"]();\n';

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "open", within: "gate", to: "openGate" }]),
    ).toEqual([
      "packages/a/src/text.ts: open in gate to openGate: it is also reached where it is no name of code, in packages/a/src/text.ts",
    ]);
  });

  it("gives a name that would mean another thing where the old name was used", () => {
    const text =
      "const limit = 1;\nexport function capOf(count: number) {\n  return (offset: number) => count + offset + limit;\n}\n";

    expect(reasonsOfRefusal({ [file]: text }, [{ file, name: "limit", to: "offset" }])).toEqual([
      "packages/a/src/text.ts: limit to offset: the new name would mean another thing in reach of it",
    ]);
  });

  it("names no declaration, or more than one, or a file that is not there", () => {
    const text = "export function openGate(width: number) {}\nexport function closeGate(width: number) {}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [
        { file, name: "height", to: "heightOfGate" },
        { file, name: "width", to: "widthOfGate" },
        { file: "packages/a/src/missing.ts", name: "width", to: "widthOfGate" },
      ]),
    ).toEqual([
      "packages/a/src/text.ts: height to heightOfGate: no declaration of the name was found there",
      "packages/a/src/text.ts: width to widthOfGate: no declaration of the name was found there",
      "packages/a/src/missing.ts: width to widthOfGate: the file is not a source file of the repository",
    ]);
  });

  it("names a member of an enum, which is a field", () => {
    const text = "export enum Side {\n  left,\n}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "left", within: "Side", to: "leftSide" }]),
    ).toEqual([
      "packages/a/src/text.ts: left in Side to leftSide: a field may be written outside the code, in a log or a file: it is kept",
    ]);
  });

  it("names a method whose name is a text, which is no name of code", () => {
    const text = 'export const gate = { "open"() {} };\n';

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "open", within: "gate", to: "openGate" }]),
    ).toEqual([
      "packages/a/src/text.ts: open in gate to openGate: no declaration of the name was found there",
    ]);
  });

  it("renames a binding taken out of an object whose key is a text", () => {
    const text = 'const box = { "width": 1 };\nexport const { width } = box;\n';

    expect(reasonsOfRefusal({ [file]: text }, [{ file, name: "width", to: "widthOfBox" }])).toEqual([
      "packages/a/src/text.ts: width to widthOfBox: it is also reached where it is no name of code, in packages/a/src/text.ts",
    ]);
  });

  it("names a name declared twice where it is held", () => {
    const text = "var width = 1;\nvar width = 2;\nexport { width };\n";

    expect(reasonsOfRefusal({ [file]: text }, [{ file, name: "width", to: "widthOfGate" }])).toEqual([
      "packages/a/src/text.ts: width to widthOfGate: more than one declaration of the name was found there",
    ]);
  });

  it("gives a word that the language keeps, which no declaration can then be named", () => {
    const text = "export function openGate(width: number) {\n  return width;\n}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "width", within: "openGate", to: "return" }]),
    ).toEqual([
      "packages/a/src/text.ts: width in openGate to return: the new name would mean another thing in reach of it",
    ]);
  });

  it("gives a name that would reach as many places, but other ones", () => {
    const text =
      "let limit = 1;\nexport function capOf(offset: number) {\n  return limit + offset;\n}\nexport const shown = offset;\n";

    expect(reasonsOfRefusal({ [file]: text }, [{ file, name: "limit", to: "offset" }])).toEqual([
      "packages/a/src/text.ts: limit to offset: the new name would mean another thing in reach of it",
    ]);
  });

  it("renames one place that another row renames too", () => {
    const text = "export function openGate(width: number) {\n  return width;\n}\n";
    const row = { file, name: "width", within: "openGate", to: "widthOfGate" };

    expect(reasonsOfRefusal({ [file]: text }, [row, row])).toEqual([
      "two rows rename one place, packages/a/src/text.ts at 25",
      "two rows rename one place, packages/a/src/text.ts at 51",
    ]);
  });

  it("renames a method that some code reaches by a string, in each place", () => {
    const text = 'export const gate = { open() {} };\ngate["open"]();\ngate["open"]();\n';

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "open", within: "gate", to: "openGate" }]),
    ).toEqual([
      "packages/a/src/text.ts: open in gate to openGate: it is also reached where it is no name of code, in packages/a/src/text.ts, packages/a/src/text.ts",
    ]);
  });

  it("renames a method that two types of the same package declare as a field", () => {
    const text =
      "type Port = { open: () => void };\ntype Hatch = { open: () => void };\nexport class Door implements Port, Hatch {\n  open() {}\n}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "open", within: "Door", to: "openDoor" }]),
    ).toEqual([
      "packages/a/src/text.ts: open in Door to openDoor: it also names a field, at packages/a/src/text.ts at 14, packages/a/src/text.ts at 49",
    ]);
  });

  it("renames a method that a type of the same package declares as a field", () => {
    const text = "type Port = { open: () => void };\nexport class Door implements Port {\n  open() {}\n}\n";

    expect(
      reasonsOfRefusal({ [file]: text }, [{ file, name: "open", within: "Door", to: "openDoor" }]),
    ).toEqual([
      "packages/a/src/text.ts: open in Door to openDoor: it also names a field, at packages/a/src/text.ts at 14",
    ]);
  });

  it("renames a method that a dependency declares", () => {
    const text = 'import type { Port } from "dependency";\nexport const door: Port = { open() {} };\n';
    const files = {
      ".gitignore": "node_modules\n",
      "node_modules/dependency/package.json": '{ "name": "dependency", "types": "index.d.ts" }\n',
      "node_modules/dependency/index.d.ts": "export interface Port { open(): void }\n",
      [file]: text,
    };

    expect(reasonsOfRefusal(files, [{ file, name: "open", within: "door", to: "openDoor" }])).toEqual([
      "packages/a/src/text.ts: open in door to openDoor: it is also reached where it is no name of code, in node_modules/dependency/index.d.ts",
    ]);
  });
});
