import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../typescript-parser.ts";
import { functionNameTakenFindings } from "./function-names.ts";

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
        fix: "One meaning has one name in the whole repository: keep one of the functions and import it, or name each for what only it does.",
      },
      {
        rule: "boros/function-name-taken",
        where: "fixture/door.ts:1",
        problem: "The function name openGate is also declared at fixture/gate.ts:2.",
        fix: "One meaning has one name in the whole repository: keep one of the functions and import it, or name each for what only it does.",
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
