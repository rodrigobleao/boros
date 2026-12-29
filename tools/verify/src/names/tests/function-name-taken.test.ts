import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { functionNameTakenFindings } from "../function-names.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function findingsAcrossFiles(textOfEachPath: Record<string, string>) {
  return functionNameTakenFindings(
    Object.entries(textOfEachPath).map(([path, text]) => parser.parseSourceFile(path, text)),
  );
}

describe("a function name taken by another file", () => {
  it("is refused in both files, each naming the place of the other", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "const one = 1;\nexport function openGate() {}\n",
      "fixture/door.ts": "export const openGate = () => 1;\n",
    });

    expect(findings).toEqual([
      {
        rule: "boros/function-name-taken",
        where: "fixture/gate.ts:2",
        problem: "The function name openGate is also declared at fixture/door.ts:1.",
        fix: "One meaning has one name in the whole repository. Merge first: if the functions do the same thing, keep the one that both may import and delete the other. Then rename only what is left, each for what only it does.",
      },
      {
        rule: "boros/function-name-taken",
        where: "fixture/door.ts:1",
        problem: "The function name openGate is also declared at fixture/gate.ts:2.",
        fix: "One meaning has one name in the whole repository. Merge first: if the functions do the same thing, keep the one that both may import and delete the other. Then rename only what is left, each for what only it does.",
      },
    ]);
  });

  it("names every other file that declares it", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "function openGate() {}\n",
      "fixture/door.ts": "function openGate() {}\n",
      "fixture/lock.ts": "function openGate() {}\n",
    });

    expect(findings.map((finding) => finding.problem)).toEqual([
      "The function name openGate is also declared at fixture/door.ts:1, fixture/lock.ts:1.",
      "The function name openGate is also declared at fixture/gate.ts:1, fixture/lock.ts:1.",
      "The function name openGate is also declared at fixture/gate.ts:1, fixture/door.ts:1.",
    ]);
  });
});

describe("a function name that no other file takes", () => {
  it("is let through when the other file only passes the function on, under its name or bound to it", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "export function openGate() {}\nexport function closeGate() {}\n",
      "fixture/index.ts": 'export { openGate } from "./gate.ts";\n',
      "fixture/door.ts":
        'import { closeGate as closeGateOfGate } from "./gate.ts";\nexport const closeGate = closeGateOfGate;\n',
    });

    expect(findings).toEqual([]);
  });

  it("is let through when the other function is not at the top level of its file", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "export function openGate() {}\n",
      "fixture/door.ts":
        "function buildDoor() {\n  const openGate = () => 1;\n  return { openGate() {} };\n}\n",
    });

    expect(findings).toEqual([]);
  });

  it("is let through for two files that declare functions of different names", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "export function openGate() {}\n",
      "fixture/door.ts": "export function openDoor() {}\n",
    });

    expect(findings).toEqual([]);
  });
});

describe("the files that the rule of one name leaves out", () => {
  it.each([
    ["two test files", "fixture/gate.test.ts", "fixture/door.test.ts"],
    ["a test file and a source file", "fixture/gate.test.ts", "fixture/door.ts"],
    ["a source file and a test file", "fixture/gate.ts", "fixture/door.test.ts"],
    ["two files of folders named testing", "fixture/testing/gate.ts", "other/testing/gate.ts"],
    ["a file of a folder named testing and a source file", "fixture/testing/gate.ts", "fixture/gate.ts"],
    ["two fixtures of lint rules", "lint-rules/fixtures/gate.good.ts", "lint-rules/fixtures/gate.bad.ts"],
    ["a fixture of a lint rule and a source file", "lint-rules/fixtures/gate.good.ts", "fixture/gate.ts"],
  ])("let %s declare a function of the same name", (_which, onePath, otherPath) => {
    const findings = findingsAcrossFiles({
      [onePath]: "function openGate() {}\n",
      [otherPath]: "const openGate = () => 1;\n",
    });

    expect(findings).toEqual([]);
  });

  it("still hold two source files to one name when a test file declares it too", () => {
    const findings = findingsAcrossFiles({
      "fixture/gate.ts": "function openGate() {}\n",
      "fixture/gate.test.ts": "function openGate() {}\n",
      "fixture/door.ts": "function openGate() {}\n",
    });

    expect(findings.map((finding) => `${finding.where}: ${finding.problem}`)).toEqual([
      "fixture/gate.ts:1: The function name openGate is also declared at fixture/door.ts:1.",
      "fixture/door.ts:1: The function name openGate is also declared at fixture/gate.ts:1.",
    ]);
  });
});
