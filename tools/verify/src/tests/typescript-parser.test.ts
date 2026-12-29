import { SyntaxKind } from "typescript/ast";
import { describe, expect, it } from "vitest";
import { withTypeScriptParser } from "../typescript-parser.ts";

describe("the parser of TypeScript", () => {
  it("gives back the path and the text beside the tree it read in them", () => {
    const parsed = withTypeScriptParser((parseSourceFile) =>
      parseSourceFile("fixture/one.ts", "const one = 1;\n"),
    );

    expect(parsed.path).toBe("fixture/one.ts");
    expect(parsed.text).toBe("const one = 1;\n");
    expect(parsed.syntaxTree.statements.map((statement) => statement.kind)).toEqual([
      SyntaxKind.VariableStatement,
    ]);
  });

  it("stops its compiler when the work it was started for ends", () => {
    const parseAfterTheWorkEnded = withTypeScriptParser((parseSourceFile) => parseSourceFile);

    expect(() => parseAfterTheWorkEnded("fixture/late.ts", "const late = 1;\n")).toThrow();
  });

  it("stops its compiler also when the work throws, and lets the failure through", () => {
    let parseAfterTheWorkFailed = (_path: string, _text: string): unknown => undefined;
    const failingWork = () =>
      withTypeScriptParser((parseSourceFile) => {
        parseAfterTheWorkFailed = parseSourceFile;
        parseSourceFile("fixture/first.ts", "const first = 1;\n");
        throw new Error("the work failed");
      });

    expect(failingWork).toThrow("the work failed");
    expect(() => parseAfterTheWorkFailed("fixture/late.ts", "const late = 1;\n")).toThrow();
  });
});
