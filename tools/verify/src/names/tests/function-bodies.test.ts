import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { functionBodyTakenFindings } from "../function-bodies.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function findingsAcrossFiles(textOfEachPath: Record<string, string>) {
  return functionBodyTakenFindings(
    Object.entries(textOfEachPath).map(([path, text]) => parser.parseSourceFile(path, text)),
  );
}

function placesRefused(textOfEachPath: Record<string, string>): string[] {
  return findingsAcrossFiles(textOfEachPath).map((finding) => finding.where);
}

describe("two functions with the same parameters and the same body", () => {
  it("are refused in both files, each naming the other, and the refusal says to merge them", () => {
    const findings = findingsAcrossFiles({
      "fixture/sessions.ts":
        "const one = 1;\nexport function sessionsIn(log: string[]) {\n  return log.length;\n}\n",
      "fixture/history.ts": "export const sessionsOf = (log: string[]) => {\n  return log.length;\n};\n",
    });

    expect(findings).toEqual([
      {
        rule: "boros/function-body-taken",
        where: "fixture/sessions.ts:2",
        problem: "sessionsIn does what sessionsOf at fixture/history.ts:1 does, word for word.",
        fix: "Two functions with the same parameters and the same body are one function. Keep the one that both may import and delete the other, before you rename either.",
      },
      {
        rule: "boros/function-body-taken",
        where: "fixture/history.ts:1",
        problem: "sessionsOf does what sessionsIn at fixture/sessions.ts:2 does, word for word.",
        fix: "Two functions with the same parameters and the same body are one function. Keep the one that both may import and delete the other, before you rename either.",
      },
    ]);
  });

  it("are refused whatever the layout of their text, in one file, and through a function expression", () => {
    const findings = findingsAcrossFiles({
      "fixture/count.ts": [
        "function countLines(text: string) { return text.split('\\n').length; }",
        "const countRows = function (text: string) {",
        "  return text.split('\\n')",
        "    .length;",
        "};",
        "",
      ].join("\n"),
      "fixture/other.ts":
        "function countParts(text: string) {\n  // a comment is no part of the body\n  return text.split('\\n').length;\n}\n",
    });

    expect(findings.map((finding) => finding.problem)).toEqual([
      "countLines does what countRows at fixture/count.ts:2, countParts at fixture/other.ts:1 does, word for word.",
      "countRows does what countLines at fixture/count.ts:1, countParts at fixture/other.ts:1 does, word for word.",
      "countParts does what countLines at fixture/count.ts:1, countRows at fixture/count.ts:2 does, word for word.",
    ]);
  });
});

describe("functions that are no twins", () => {
  it("differ in a parameter or in the body", () => {
    expect(
      placesRefused({
        "fixture/a.ts": "function countLines(text: string) {\n  return text.length;\n}\n",
        "fixture/b.ts": "function countWords(words: string) {\n  return words.length;\n}\n",
        "fixture/c.ts": "function countSigns(text: number) {\n  return text.length;\n}\n",
        "fixture/d.ts": "function countMarks(text: string) {\n  return text.size;\n}\n",
        "fixture/e.ts": 'const sayHello = () => "a b";\n',
        "fixture/f.ts": 'const sayHi = () => "ab";\n',
        "fixture/g.ts": "function addBoth(a, b) {\n  return 1;\n}\n",
        "fixture/h.ts": "function addOne(ab) {\n  return 1;\n}\n",
      }),
    ).toEqual([]);
  });

  it("are those not at the top level, those with no body, and names bound to no function", () => {
    expect(
      placesRefused({
        "fixture/a.ts": "function openGate() {\n  const shut = () => 1;\n  return shut;\n}\n",
        "fixture/b.ts":
          "export const shut = () => 1;\nexport const closed = 1;\nexport function declared(): void;\n",
        "fixture/c.ts":
          "export const closing = 1;\nexport function declaring(): void;\nconst [first] = [() => 1];\n",
        "fixture/d.ts": "const [second] = () => 1;\nconst { third } = () => 1;\n",
        "fixture/e.ts":
          'import { openGate } from "./a.ts";\nexport type Gate = number;\nopenGate();\nexport { openGate };\n',
      }),
    ).toEqual([]);
  });

  it("are left alone in test files, in folders named testing and in fixtures of lint rules", () => {
    const body = "(text: string) => text.length;\n";

    expect(
      placesRefused({
        "fixture/a.test.ts": `const countLines = ${body}`,
        "fixture/testing/b.ts": `const countWords = ${body}`,
        "lint-rules/fixtures/c.ts": `const countSigns = ${body}`,
        "fixture/d.ts": `const countMarks = ${body}`,
      }),
    ).toEqual([]);
  });
});
