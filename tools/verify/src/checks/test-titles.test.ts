import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../typescript-parser.ts";
import { canFileDeclareTests, titlesOfTestsThatRun } from "./test-titles.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function titlesFoundIn(text: string): string[] {
  return titlesOfTestsThatRun(parser.parseSourceFile("fixture/held.test.ts", text).syntaxTree);
}

describe("the titles of the tests that run", () => {
  it("are the first text given to it and to test, between quotes or backticks", () => {
    const text = [
      'describe("a group", () => {',
      '  it("keeps the branch", () => {});',
      "  test('ends the run', () => {});",
      "  it(`names the stream`, () => {});",
      "});",
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual(["keeps the branch", "ends the run", "names the stream"]);
  });

  it("are also the ones of a test that runs once for each case", () => {
    const text = [
      'it.each([1, 2])("keeps case %s", () => {});',
      'test.each([1, 2])("ends case %s", () => {});',
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual(["keeps case %s", "ends case %s"]);
  });
});

describe("what is no title of a test that runs", () => {
  it("is the title of a test that is skipped, put off, or run only on a condition", () => {
    const text = [
      'it.skip("is skipped", () => {});',
      'it.todo("is put off");',
      'it.skipIf(true)("runs on a condition", () => {});',
      'test.skip("is skipped too", () => {});',
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual([]);
  });

  it("is the title of a test in a group that is skipped, while the group after it is read", () => {
    const text = [
      'describe.skip("a skipped group", () => {',
      '  it("never runs", () => {});',
      "});",
      'describe("a group", () => {',
      '  it("runs", () => {});',
      "});",
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual(["runs"]);
  });

  it("is the name of a group, or the text given to any other call", () => {
    const text = [
      'describe("a group", () => {});',
      'describe.each([1, 2])("a group per case", () => {});',
      'makeSuite(1)("a made suite", () => {});',
      'expect("a value").toBe("a value");',
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual([]);
  });

  it("is a title that is put together when the test runs, or a text after the title", () => {
    const text = [
      "it(`keeps $<name}`, () => {});".replaceAll("$<", "${"),
      'it(titleOfTheCase, "a second text", () => {});',
      'it("the title", "a second text", () => {});',
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual(["the title"]);
  });
});

describe("a file that can declare tests", () => {
  it("is a test file, or a file of a folder of contract suites", () => {
    const paths = [
      "packages/kernel/src/work/risk.test.ts",
      "packages/application/src/testing/work-store-contract.ts",
      "packages/kernel/src/work/risk.ts",
      "packages/kernel/src/testing.ts",
    ];

    expect(paths.filter(canFileDeclareTests)).toEqual([
      "packages/kernel/src/work/risk.test.ts",
      "packages/application/src/testing/work-store-contract.ts",
    ]);
  });
});
