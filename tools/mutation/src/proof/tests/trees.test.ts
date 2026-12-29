import type { Node } from "typescript/ast";
import { afterAll, describe, expect, it } from "vitest";
import { Reader } from "../../mutants/source.ts";
import { differencesOfTrees, type RenameAllowed } from "../trees.ts";

const reader = new Reader();
afterAll(() => reader.close());

const describeNode = (before: Node, after: Node) => `${before.getText()} | ${after.getText()}`;

function differences(before: string, after: string, renames: readonly RenameAllowed[] = []): string[] {
  return differencesOfTrees({ renames, describeNode }, reader.read(before).root, reader.read(after).root);
}

const BINDING: RenameAllowed = { name: "width", to: "widthOfText", kind: "binding" };
const METHOD: RenameAllowed = { name: "open", to: "openGate", kind: "method" };

describe("the differences of two syntax trees", () => {
  it("are none where only comments and layout differ", () => {
    expect(differences("// one\nconst width = 1; /* two */\n", "const width =\n  1;\n")).toEqual([]);
  });

  it("are none for a rename that is allowed, and name both sides of one that is not", () => {
    expect(differences("const width = 1;\n", "const widthOfText = 1;\n", [BINDING])).toEqual([]);
    expect(differences("const width = 1;\n", "const widthOfText = 1;\n")).toEqual([
      "width | widthOfText: the name width became widthOfText, which no row of the table allows there",
    ]);
    expect(
      differences("const width = 1;\n", "const widthOfText = 1;\n", [{ ...BINDING, kind: "method" }]),
    ).toHaveLength(1);
  });

  it("allow a method only as a method, and never a field or a shorthand", () => {
    expect(differences("gate.open();\n", "gate.openGate();\n", [METHOD])).toEqual([]);
    expect(
      differences("gate.open();\n", "gate.openGate();\n", [{ ...METHOD, kind: "binding" }]),
    ).toHaveLength(1);
    const field = "type Gate = { width: number };\n";
    expect(differences(field, field.replace("width", "widthOfText"), [BINDING])).toHaveLength(1);
  });

  it("allow a shorthand written out when its value is the name renamed, or its key the method renamed", () => {
    expect(
      differences("const shown = { width };\n", "const shown = { width: widthOfText };\n", [BINDING]),
    ).toEqual([]);
    expect(differences("const shown = { open };\n", "const shown = { openGate: open };\n", [METHOD])).toEqual(
      [],
    );
    expect(
      differences("const shown = { width };\n", "const shown = { width: other };\n", [BINDING]),
    ).toHaveLength(1);
  });

  it("compare the stand-in of a shorthand written out, and refuse one that is not an assignment", () => {
    const before = "({ width = 1 } = given);\n";
    expect(differences(before, "({ width: widthOfText = 1 } = given);\n", [BINDING])).toEqual([]);
    expect(differences(before, "({ width: widthOfText = 2 } = given);\n", [BINDING])).toEqual([
      "1 | 2: a value changed",
    ]);
    expect(differences(before, "({ width: other = 1 } = given);\n", [BINDING])).toHaveLength(1);
    expect(differences(before, "({ width: widthOfText ?? 1 } = given);\n", [BINDING])).toHaveLength(1);
  });

  it("allow a name taken out of an object written out, comparing its default value", () => {
    const plain = "const { width } = given;\n";
    expect(differences(plain, "const { width: widthOfText } = given;\n", [BINDING])).toEqual([]);
    expect(
      differences("const { width = 1 } = given;\n", "const { width: widthOfText = 1 } = given;\n", [BINDING]),
    ).toEqual([]);
    expect(
      differences("const { width = 1 } = given;\n", "const { width: widthOfText = 2 } = given;\n", [BINDING]),
    ).toEqual(["1 | 2: a value changed"]);
    expect(differences(plain, "const { width: widthOfText = 1 } = given;\n", [BINDING])).toEqual([
      "width | width: widthOfText = 1: a default value changed",
    ]);
    expect(differences(plain, "const { width: other } = given;\n", [BINDING])).toHaveLength(1);
    expect(differences("const { width: a } = given;\n", "const { width: b } = given;\n")).toHaveLength(1);
  });

  it("name a node that became another kind, a value that changed, and a part gained or lost", () => {
    expect(differences("const width = [1];\n", "const width = { one: 1 };\n")).toEqual([
      "[1] | { one: 1 }: a ArrayLiteralExpression became a ObjectLiteralExpression",
    ]);
    expect(differences("const width = 1;\n", "const width = 2;\n")).toEqual(["1 | 2: a value changed"]);
    expect(differences("f(1);\n", "f(1, 2);\n")).toEqual([
      "f(1) | f(1, 2): a CallExpression gained or lost a part",
    ]);
    expect(differences("f(1, 2);\n", "f(1);\n")).toEqual([
      "f(1, 2) | f(1): a CallExpression gained or lost a part",
    ]);
  });
});
