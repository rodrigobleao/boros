import { isCallExpression, type Node } from "typescript/ast";
import { describe, expect, it } from "vitest";
import { clip, codeOf, lineOf, Reader, same, startOf } from "../source.ts";

const CODE = ["first();", "", "  // a comment of the reader", "  second(1, 2);", "third();"].join("\n");

/** Every node of a tree, the file itself first. */
function nodesOf(root: Node): Node[] {
  const found: Node[] = [root];
  root.forEachChild((child) => {
    found.push(...nodesOf(child));
  });
  return found;
}

describe("a file that was read", () => {
  const reader = new Reader();
  const source = reader.read(CODE);
  const calls = nodesOf(source.root).filter(isCallExpression);

  it("is a tree of its code, read as TypeScript", () => {
    expect(calls.map((call) => codeOf(source, call))).toEqual(["first()", "second(1, 2)", "third()"]);
    const typed = reader.read("const x: number = f<string>(1);");
    expect(
      nodesOf(typed.root)
        .filter(isCallExpression)
        .map((call) => codeOf(typed, call)),
    ).toEqual(["f<string>(1)"]);
  });

  it("says where the code of a node starts, after the spaces and the comments before it", () => {
    const second = calls[1];
    if (!second) throw new Error("The second call was not found.");
    expect(startOf(source, second)).toBe(CODE.indexOf("second"));
    // The node itself starts where the one before it ended, with what lies between.
    expect(second.pos).toBeLessThan(CODE.indexOf("// a comment"));
  });

  it("says which line each place is on, the first line being 1", () => {
    const lineAt = (text: string) => lineOf(source, CODE.indexOf(text));
    expect(lineOf(source, 0)).toBe(1);
    expect(lineAt("first();")).toBe(1);
    // The end of a line is still on that line, and the place right after it is on the next.
    expect(lineOf(source, CODE.indexOf("\n"))).toBe(1);
    expect(lineOf(source, CODE.indexOf("\n") + 1)).toBe(2);
    expect(lineAt("  // a comment")).toBe(3);
    expect(lineAt("second")).toBe(4);
    expect(lineAt("third")).toBe(5);
    expect(lineOf(source, CODE.length - 1)).toBe(5);
    expect(lineOf(reader.read("one line"), 4)).toBe(1);
  });

  it("tells two nodes of the same place and kind for the same, and no others", () => {
    const [first, second] = calls;
    if (!first || !second) throw new Error("The calls were not found.");
    const again = nodesOf(reader.read(CODE).root).filter(isCallExpression)[0];
    expect(again && same(first, again)).toBe(true);
    expect(same(first, second)).toBe(false);
    // A call and the statement around it start at the same place, and are not the same node.
    const statement = nodesOf(source.root).find((node) => node.pos === first.pos && node.end !== first.end);
    expect(statement && same(first, statement)).toBe(false);
  });

  it("reads nothing more once it is closed", () => {
    const closed = new Reader();
    closed.read("a();");
    closed.close();
    expect(() => closed.read("b();")).toThrow();
    reader.close();
  });
});

describe("a piece of code to quote", () => {
  it("is put on one line, with one space where it had several or a line end", () => {
    expect(clip("  call(\n    first,\n    second,\n  )  ")).toBe("call( first, second, )");
  });

  it("is kept whole up to seventy characters, and cut to that with a mark when it is longer", () => {
    const seventy = "x".repeat(70);
    expect(clip(seventy)).toBe(seventy);
    expect(clip(`${seventy}y`)).toBe(`${"x".repeat(67)}...`);
    expect(clip(`${seventy}y`)).toHaveLength(70);
  });
});
