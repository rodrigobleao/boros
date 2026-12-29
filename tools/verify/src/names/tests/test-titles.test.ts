import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { collectTitlesOfTests, type TitlesOfTests } from "../test-titles.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

function titlesOfTestsIn(text: string): TitlesOfTests {
  const titles: TitlesOfTests = { alwaysRun: new Set(), runOnACondition: new Set() };
  collectTitlesOfTests(parser.parseSourceFile("fixture/held.test.ts", text).syntaxTree, titles);
  return titles;
}

function titlesFoundIn(text: string): string[] {
  return [...titlesOfTestsIn(text).alwaysRun];
}

function titlesOnAConditionFoundIn(text: string): string[] {
  return [...titlesOfTestsIn(text).runOnACondition];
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

  it("is the title of a test inside a group that is skipped, while the test after the group is read", () => {
    const text = [
      'describe.skip("a skipped group", () => {',
      '  describe("a group inside it", () => {',
      '    it("never runs", () => {});',
      "  });",
      "});",
      'it("runs", () => {});',
      "",
    ].join("\n");

    expect(titlesFoundIn(text)).toEqual(["runs"]);
    expect(titlesOnAConditionFoundIn(text)).toEqual([]);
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

describe("the titles of the tests that run only on a condition", () => {
  it("are the ones of a test that is skipped or run on a condition, of it and of test", () => {
    const text = [
      'it.skipIf(true)("skips where docker is missing", () => {});',
      'it.runIf(true)("runs where docker is there", () => {});',
      'test.skipIf(true)("skips on windows", () => {});',
      'test.runIf(true)("runs on linux", () => {});',
      'it.only("is no test on a condition", () => {});',
      "",
    ].join("\n");

    expect(titlesOnAConditionFoundIn(text)).toEqual([
      "skips where docker is missing",
      "runs where docker is there",
      "skips on windows",
      "runs on linux",
    ]);
    expect(titlesFoundIn(text)).toEqual([]);
  });

  it("are the ones of every test inside a group that is skipped or run on a condition, at any depth", () => {
    const text = [
      'describe.skipIf(true)("a group that needs docker", () => {',
      '  it("starts a container", () => {});',
      '  describe("a group inside it", () => {',
      '    test.each([1, 2])("stops container %s", () => {});',
      "  });",
      "});",
      'describe.runIf(true)("a group that needs linux", () => {',
      '  it("reads the cgroup", () => {});',
      "});",
      'it("runs on every machine", () => {});',
      "",
    ].join("\n");

    expect(titlesOnAConditionFoundIn(text)).toEqual([
      "starts a container",
      "stops container %s",
      "reads the cgroup",
    ]);
    expect(titlesFoundIn(text)).toEqual(["runs on every machine"]);
  });

  it("leave out the name of a group on a condition, and a group made by another call", () => {
    const text = [
      'describe.skipIf(true)("a group that needs docker", () => {});',
      'describe.each([1, 2])("a group per case", () => {',
      '  it("runs for each case", () => {});',
      "});",
      'makeSuite(true)("a made suite", () => {',
      '  it("runs in the made suite", () => {});',
      "});",
      "",
    ].join("\n");

    expect(titlesOnAConditionFoundIn(text)).toEqual([]);
    expect(titlesFoundIn(text)).toEqual(["runs for each case", "runs in the made suite"]);
  });
});
