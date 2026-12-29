import { startTypeScriptParser } from "@boros/verify/typescript-parser.ts";
import { afterAll, describe, expect, it } from "vitest";
import { commentsTakenOut, textWithoutComments } from "../comments.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function withoutComments(text: string, path = "packages/kernel/src/gate.ts"): string {
  return textWithoutComments(parser.parseSourceFile(path, text));
}

describe("taking the comments out of a file", () => {
  it("takes out a comment that stands on its lines, with those lines, and only them", () => {
    const text = [
      "/**",
      " * Opens a gate.",
      " */",
      "export function openGate(): number {",
      "  // the first step",
      "  return 1;",
      "}",
      "// at the end",
    ].join("\n");

    expect(withoutComments(text)).toBe("export function openGate(): number {\n  return 1;\n}\n");
  });

  it("leaves a space where a comment stood beside code, so that no two tokens meet", () => {
    expect(withoutComments("const one = 1; // one\nconst two = one/* two */+1;\n")).toBe(
      "const one = 1;  \nconst two = one +1;\n",
    );
  });

  it("leaves a line break where a comment of several lines stood inside a line, so that a return still ends", () => {
    expect(withoutComments("function last() {\n  return /* nothing\n  */ 1;\n}\n")).toBe(
      "function last() {\n  return \n 1;\n}\n",
    );
  });

  it("keeps the lines that a program reads, and the line that names an interpreter", () => {
    const text = [
      "#!/usr/bin/env node",
      '// why: a rebase outlives its process; held by "keeps the branch"',
      "const one = 1;",
      "// unobservable: no test sees the log",
      "const two = 2;",
      "",
    ].join("\n");

    expect(withoutComments(text)).toBe(text);
  });

  it("keeps the mark of a lint fixture in the folder of the lint rules, and takes it out anywhere else", () => {
    const text = "const one = 1; // expect: boros/no-loose-number\n";

    expect(withoutComments(text, "lint-rules/fixtures/anywhere/one.ts")).toBe(text);
    expect(withoutComments(text)).toBe("const one = 1;  \n");
  });

  it("takes out a mark that names no reason, as the check refuses it", () => {
    expect(withoutComments("// unobservable: \nconst one = 1;\n")).toBe("const one = 1;\n");
  });

  it("leaves what only looks like a comment inside a string, a template or a regular expression", () => {
    const placeholder = ["$", "{url}"].join("");
    const text = `const url = "http://host";\nconst said = \`// ${placeholder} /* */\`;\nconst slashes = /\\/\\//;\n`;

    expect(withoutComments(text)).toBe(text);
  });
});

describe("the comments a sweep takes out", () => {
  it("are every comment but those a program reads", () => {
    const text = '// one\n/* two */\n// why: a reason; held by "a test"\nconst one = 1;\n';

    expect(commentsTakenOut(parser.parseSourceFile("packages/kernel/src/gate.ts", text))).toHaveLength(2);
  });
});
