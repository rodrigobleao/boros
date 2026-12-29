import type { Identifier, Node } from "typescript/ast";
import { isIdentifier } from "typescript/ast";
import { API } from "typescript/sync";
import { afterAll, describe, expect, it } from "vitest";
import { declarationsNamed, kindOfDeclarationNamed, nameOfHolder } from "../declarations.ts";
import { placeOfName } from "../places.ts";

const compiler = new API();
afterAll(() => compiler.close());

const parser = {
  parseSourceFile: (path: string, text: string) => ({
    syntaxTree: compiler.createSourceFile(`/${path}`, text).sourceFile,
  }),
};

function identifiersIn(node: Node): Identifier[] {
  const own = isIdentifier(node) ? [node] : [];
  const below: Identifier[] = [];
  node.forEachChild((child) => {
    below.push(...identifiersIn(child));
  });
  return [...own, ...below];
}

function placesOfName(text: string, name: string, path = "fixture/gate.ts"): string[] {
  return identifiersIn(parser.parseSourceFile(path, text).syntaxTree)
    .filter((identifier) => identifier.text === name)
    .map(placeOfName);
}

function kindsOfDeclarations(text: string, name: string): string[] {
  return identifiersIn(parser.parseSourceFile("fixture/gate.ts", text).syntaxTree)
    .filter((identifier) => identifier.text === name)
    .map(
      (identifier) =>
        `${kindOfDeclarationNamed(identifier) ?? "use"} in ${nameOfHolder(identifier.parent) ?? "the file"}`,
    );
}

describe("the place of a name", () => {
  it("is a binding where it names a value, a function, a type or an import", () => {
    expect(
      placesOfName(
        "import { open } from './door.ts';\nconst gate: Gate = open;\nopen.call(gate);\ntype Gate = typeof open;\n",
        "open",
      ),
    ).toEqual(["binding", "binding", "binding", "binding"]);
  });

  it("is a shorthand where one name is both the key and the value", () => {
    expect(
      placesOfName(
        "const open = 1;\nconst gate = { open };\nconst { open: _, ...rest } = gate;\nconst { open: o2 } = gate;\nfunction f({ open }: { open: number }) {}\n",
        "open",
      ),
    ).toEqual(["binding", "shorthand", "method", "method", "shorthand", "field"]);
  });

  it("is a method where it names a member that a function fills, or a member that is read", () => {
    const text =
      "type Gate = { open(): void };\nclass Door { open() {} }\nconst gate = { open: () => {}, shut: function () {}, lock: unlock };\ngate.open();\ntype Kind = Names.open;\n";

    expect(placesOfName(text, "open")).toEqual(["method", "method", "method", "method", "method"]);
    expect(placesOfName(text, "shut")).toEqual(["method"]);
    expect(placesOfName(text, "lock")).toEqual(["method"]);
  });

  it("is a field where it names a member that holds a value", () => {
    const text = [
      "type Gate = { width: number };",
      "class Door { width = 1; get height() { return 1; } set depth(value: number) {} }",
      "const gate = { width: 1 };",
      "enum Side { width }",
      "",
    ].join("\n");

    expect(placesOfName(text, "width")).toEqual(["field", "field", "field", "field"]);
    expect(placesOfName(text, "height")).toEqual(["field"]);
    expect(placesOfName(text, "depth")).toEqual(["field"]);
  });

  it("is a field where it names an attribute of an element of JSX", () => {
    expect(placesOfName("export const shown = <Gate width={1} />;\n", "width", "fixture/gate.tsx")).toEqual([
      "field",
    ]);
  });
});

describe("the declaration of a name", () => {
  it("is a binding, a method or a field, held by the nearest function, class, type or constant that has a name", () => {
    const text = [
      "function openGate(width: number) {",
      "  const height = (depth: number) => depth;",
      "}",
      "class Door<Width> {",
      "  constructor(private readonly size: number, plain: number) {}",
      "  open() {}",
      "  width = 1;",
      "}",
      "interface Port { open(): void; width: number }",
      "const port = { open() {}, width: 1 };",
      "",
    ].join("\n");

    expect(kindsOfDeclarations(text, "width")).toEqual([
      "binding in openGate",
      "field in Door",
      "field in Port",
      "field in port",
    ]);
    expect(kindsOfDeclarations(text, "depth")).toEqual(["binding in height", "use in height"]);
    expect(kindsOfDeclarations(text, "open")).toEqual(["method in Door", "method in Port", "method in port"]);
    expect(kindsOfDeclarations(text, "size")).toEqual(["field in Door"]);
    expect(kindsOfDeclarations(text, "plain")).toEqual(["binding in Door"]);
    expect(kindsOfDeclarations(text, "Width")).toEqual(["binding in Door"]);
    expect(kindsOfDeclarations(text, "openGate")).toEqual(["binding in the file"]);
  });

  it("is a binding where it names a class, an interface or an enum, and a field where it names an accessor or a member of an enum", () => {
    const text = [
      "class Door {",
      "  get width() { return 1; }",
      "  set width(value: number) {}",
      "}",
      "interface Port {}",
      "enum Side { left }",
      "",
    ].join("\n");

    expect(kindsOfDeclarations(text, "Door")).toEqual(["binding in the file"]);
    expect(kindsOfDeclarations(text, "Port")).toEqual(["binding in the file"]);
    expect(kindsOfDeclarations(text, "Side")).toEqual(["binding in the file"]);
    expect(kindsOfDeclarations(text, "width")).toEqual(["field in Door", "field in Door"]);
    expect(kindsOfDeclarations(text, "left")).toEqual(["field in Side"]);
  });

  it("is held by a method or the signature of a method, and not by a field that a function fills", () => {
    const text = [
      "class Door {",
      "  open(width: number) {}",
      "  shut = (height: number) => height;",
      "}",
      "interface Port { open(depth: number): void }",
      "",
    ].join("\n");

    expect(kindsOfDeclarations(text, "width")).toEqual(["binding in open"]);
    expect(kindsOfDeclarations(text, "height")).toEqual(["binding in Door", "use in Door"]);
    expect(kindsOfDeclarations(text, "depth")).toEqual(["binding in open"]);
  });

  it("is none where the name is used in the value or the default of a declaration", () => {
    const text = "const height = width;\nfunction openGate(depth = width) {}\n";

    expect(kindsOfDeclarations(text, "width")).toEqual(["use in the file", "use in openGate"]);
  });

  it("is found by its name and by what holds it, a use of the name being none", () => {
    const tree = parser.parseSourceFile(
      "fixture/gate.ts",
      "const width = 1;\nfunction openGate(width: number) {\n  return width;\n}\n",
    ).syntaxTree;

    expect(declarationsNamed(tree, "width", undefined).map((found) => found.getStart())).toEqual([6]);
    expect(declarationsNamed(tree, "width", "openGate").map((found) => found.getStart())).toEqual([35]);
    expect(declarationsNamed(tree, "width", "closeGate")).toEqual([]);
  });
});
