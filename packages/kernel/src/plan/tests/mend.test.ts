import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type FileChangedSince, type HunkOfLines, judgeMend } from "../mend.ts";
import { RiskSchema } from "../risk.ts";

const risk = RiskSchema.parse({});
const TEST = "src/price.test.ts";
const NOT_ONLY_TESTS = { kind: "not_only_tests" };
const LOOSENS_TEST = { kind: "loosens_test" };
const onlyAddsTo = (...paths: string[]) => ({ kind: "only_adds_to_tests", paths });

function changedFile(path: string, hunks: readonly HunkOfLines[]): FileChangedSince {
  return {
    file: { kind: "named", path },
    change: "changed",
    hasOtherModeOrKind: false,
    content: { kind: "text", hunks },
  };
}

function adding(path: string, ...added: string[]): FileChangedSince {
  return changedFile(path, [{ removed: [], added }]);
}

function newFile(path: string, ...added: string[]): FileChangedSince {
  return { ...adding(path, ...added), change: "new" };
}

const judge = (files: readonly FileChangedSince[], pathsRunByName: readonly string[] = []) =>
  judgeMend(files, risk, pathsRunByName);

const replacing = (removed: string[], added: string[]) => judge([changedFile(TEST, [{ removed, added }])]);

describe("a mend that only adds to tests", () => {
  it("is one of new tests and of lines added to tests that were there, and its paths are named", () => {
    const files = [adding(TEST, "it('is free', () => {", "});"), newFile("tests/new.ts", "it.only(")];
    expect(judge(files)).toEqual(onlyAddsTo(TEST, "tests/new.ts"));
  });

  it("is not one that changes nothing", () => {
    expect(judge([])).toEqual(NOT_ONLY_TESTS);
  });

  it("is not one that touches a file that is no test, wherever it stands among them", () => {
    expect(judge([adding("src/price.ts", "a")])).toEqual(NOT_ONLY_TESTS);
    expect(judge([adding(TEST, "a"), newFile("src/price.ts", "a")])).toEqual(NOT_ONLY_TESTS);
    expect(judge([newFile("src/price.ts", "a"), adding(TEST, "a")])).toEqual(NOT_ONLY_TESTS);
  });

  it("is not one that touches what decides the checks, though its path is also that of a test", () => {
    expect(judge([adding("tests/conftest.py", "a")])).toEqual(NOT_ONLY_TESTS);
    expect(judge([adding("tests/test_price.py", "a")])).toEqual(onlyAddsTo("tests/test_price.py"));
  });

  it("is not one that touches a path that a gate or the setup runs by name", () => {
    expect(judge([adding(TEST, "a")], ["src/other.test.ts", TEST])).toEqual(NOT_ONLY_TESTS);
    expect(judge([adding(TEST, "a")], ["src/other.test.ts"])).toEqual(onlyAddsTo(TEST));
  });

  it("follows the lists of the owner", () => {
    const own = RiskSchema.parse({ judges: { paths: ["checks/own/**"], tests: ["checks/**"] } });
    expect(judgeMend([adding("checks/a.ts", "a")], own, [])).toEqual(onlyAddsTo("checks/a.ts"));
    expect(judgeMend([adding("checks/own/a.ts", "a")], own, [])).toEqual(NOT_ONLY_TESTS);
    expect(judgeMend([adding(TEST, "a")], own, [])).toEqual(NOT_ONLY_TESTS);
  });

  it("takes a pattern whose files are to come for any other", () => {
    const own = RiskSchema.parse({
      judges: {
        paths: [{ path: "proofs/own/**", toCome: true }],
        tests: [{ path: "proofs/**", toCome: true }],
      },
    });
    expect(judgeMend([adding("proofs/a.ts", "a")], own, [])).toEqual(onlyAddsTo("proofs/a.ts"));
    expect(judgeMend([adding("proofs/own/a.ts", "a")], own, [])).toEqual(NOT_ONLY_TESTS);
  });

  it("is not one with a name that cannot be read, or a new file that is binary or no plain file", () => {
    const made = newFile(TEST, "a");
    expect(judge([adding(TEST, "a"), { ...made, file: { kind: "unreadable" } }])).toEqual(NOT_ONLY_TESTS);
    expect(judge([adding(TEST, "a"), { ...made, content: { kind: "binary" } }])).toEqual(NOT_ONLY_TESTS);
    expect(judge([adding(TEST, "a"), { ...made, hasOtherModeOrKind: true }])).toEqual(NOT_ONLY_TESTS);
  });
});

describe("a test that was there", () => {
  const added = adding(TEST, "a");

  it("is loosened when it is gone, changed mode or kind, is binary, or changed in what no line shows", () => {
    expect(judge([added])).toEqual(onlyAddsTo(TEST));
    expect(judge([{ ...added, change: "gone" }])).toEqual(LOOSENS_TEST);
    expect(judge([{ ...added, hasOtherModeOrKind: true }])).toEqual(LOOSENS_TEST);
    expect(judge([{ ...added, content: { kind: "binary" } }])).toEqual(LOOSENS_TEST);
    expect(judge([changedFile(TEST, [])])).toEqual(LOOSENS_TEST);
    expect(judge([newFile("tests/new.ts", "a"), { ...added, change: "gone" }])).toEqual(LOOSENS_TEST);
  });

  it.each([[["expect(1).toBe(1);"]], [[""]], [["// a note"]]])("is loosened when %j is taken", (removed) => {
    expect(replacing(removed, [...removed, "a"])).toEqual(LOOSENS_TEST);
    const later = changedFile(TEST, [
      { removed: [], added: ["a"] },
      { removed, added: [] },
    ]);
    expect(judge([later])).toEqual(LOOSENS_TEST);
  });

  it.each([
    "it.skip('a', () => {});",
    "describe.only('a', () => {",
    "it.todo('a');",
    "it.fails('a', () => {",
    "it.skipIf(true)('a', () => {",
    "it.runIf(false)('a', () => {",
    "it('a', { skip: true }, () => {",
    "/* it('a', () => {",
    "}); */",
    "return;",
    "  if (isLate) return ;",
    "  return",
    "it('a', () => { return });",
    "  return // later",
  ])("is loosened by the added line %j", (line) => {
    expect(judge([adding(TEST, "a", line, "b")])).toEqual(LOOSENS_TEST);
    expect(judge([newFile(TEST, "a", line, "b")])).toEqual(onlyAddsTo(TEST));
  });

  it.each([
    "expect(skipped).toBe(1);",
    "const commonly = failsafe;",
    "  return price;",
    "  return (",
    "  returned;",
    "// a note",
    "const half = a / b * c;",
  ])("is not loosened by the added line %j", (line) => {
    expect(judge([adding(TEST, line)])).toEqual(onlyAddsTo(TEST));
  });
});

describe("an import taken from a test that was there", () => {
  it.each<[string, string[], string[]]>([
    ["one name more", ['import { a } from "x";'], ['import { a, b } from "x";']],
    ["other quotes and no semicolon", ['import { a } from "x";'], ["import { b, a } from 'x'"]],
    [
      "one line for each name",
      ['import { a, b as c } from "x";'],
      ["import {", "  a,", "  b as c,", "  d,", '} from "x";'],
    ],
    [
      "one line for all names",
      ["import {", "  a,", "  b", "    as c,", '} from "x";'],
      ['import { a, b as c } from "x";'],
    ],
    ["names beside the whole module", ['import x from "x";'], ['import x, { a } from "x";']],
    ["the same space of names", ['import * as x from "x";'], ['import y, * as x from "x";']],
    ["a value where a type was", ['import { type A } from "x";'], ['import { A, b } from "x";']],
    ["a type named by itself", ['import type { A } from "x";'], ['import { type A, b } from "x";']],
    ["the whole module as a value", ['import type x from "x";'], ['import x from "x";']],
    ["the whole module as a type still", ['import type x from "x";'], ["import type x from 'x'"]],
    ["a marked type and one more", ['import { type A } from "x";'], ['import { type A, b } from "x";']],
    ["types and one more", ['import type { A } from "x";'], ['import type { A, B } from "x";']],
    [
      "each of two replaced, after a new one",
      ['import { a } from "x";', 'import { b } from "y";'],
      [
        'import { n } from "n";',
        'import { a, c } from "x";',
        'import { b, d } from "y";',
        "",
        "const e = 1;",
      ],
    ],
  ])("does not loosen it when it is replaced by one with %s", (_, removed, added) => {
    expect(replacing(removed, added)).toEqual(onlyAddsTo(TEST));
  });

  it.each<[string, string[], string[]]>([
    ["nothing in its place", ['import { a } from "x";'], []],
    ["another module", ['import { a } from "x";'], ['import { a } from "y";']],
    ["a name less", ['import { a, b } from "x";'], ['import { b, c } from "x";']],
    ["another thing under the name", ['import { a } from "x";'], ['import { b as a } from "x";']],
    ["a type where a value was", ['import { a } from "x";'], ['import { type a } from "x";']],
    ["only types where a value was", ['import { a } from "x";'], ['import type { a } from "x";']],
    ["another name for the whole module", ['import x from "x";'], ['import y from "x";']],
    ["a marked type less", ['import { type A } from "x";'], ['import { type B } from "x";']],
    ["a type less", ['import type { A } from "x";'], ['import type { B } from "x";']],
    ["only types where the whole was", ['import x from "x";'], ['import type x from "x";']],
    ["a name for the whole module", ['import x from "x";'], ['import { x } from "x";']],
    ["no names it brought", ['import {} from "x";'], ['import { a } from "x";']],
    ["what cannot be read", ['import "x";'], ['import { a } from "x";']],
    [
      "a second one that is not replaced",
      ['import { a } from "x";', 'import { b } from "y";'],
      ['import { a } from "x";'],
    ],
    [
      "a line that is no import",
      ['import { a } from "x";', "const b = 1;"],
      ['import { a } from "x";', "const b = 1;"],
    ],
    [
      "a line before it that is no import",
      ["const b = 1;", 'import { a } from "x";'],
      ["const b = 1;", 'import { a } from "x";'],
    ],
    ["code before the new one", ['import { a } from "x";'], ["const t = `", 'import { a, b } from "x";']],
    ["a deeper place", ['  import { a } from "x";'], ['  import { a, b } from "x";']],
    ["code on the same line", ['import { a } from "x"; a();'], ['import { a } from "x"; a();']],
    ["quotes that do not match", ["import { a } from \"x';"], ["import { a } from \"x';"]],
  ])("loosens it with %s", (_, removed, added) => {
    expect(replacing(removed, added)).toEqual(LOOSENS_TEST);
  });

  it("loosens it when the new one stands in another place of the file", () => {
    const moved = changedFile(TEST, [
      { removed: ['import { a } from "x";'], added: [] },
      { removed: [], added: ['import { a, b } from "x";'] },
    ]);
    expect(judge([moved])).toEqual(LOOSENS_TEST);
  });

  it("loosens it when the new one brings in a name that may keep a test from running", () => {
    expect(replacing(['import { a } from "x";'], ['import { a, skip } from "x";'])).toEqual(LOOSENS_TEST);
  });
});

describe("a mend of any files", () => {
  const hunk = fc.record({
    removed: fc.array(fc.constantFrom('import { a } from "x";', "a", ""), { maxLength: 2 }),
    added: fc.array(fc.constantFrom('import { a, b } from "x";', "a", "it.skip("), { maxLength: 3 }),
  });
  const content = fc.oneof(
    fc.record({ kind: fc.constant("text" as const), hunks: fc.array(hunk, { maxLength: 3 }) }),
    fc.constant({ kind: "binary" as const }),
  );
  const fileAt = (path: fc.Arbitrary<string>): fc.Arbitrary<FileChangedSince> =>
    fc.record({
      file: path.map((named) => ({ kind: "named" as const, path: named })),
      change: fc.constantFrom("new" as const, "changed" as const, "gone" as const),
      hasOtherModeOrKind: fc.boolean(),
      content,
    });
  const tests = fc.constantFrom("a.test.ts", "tests/b.ts", "src/c_test.go");
  const others = fc.constantFrom("a.ts", "package.json", "tests/conftest.py", "testing/b.ts", "run.test.ts");
  const RUN_BY_NAME = ["run.test.ts"];

  it("is never said to only add when any of its paths is no test", async () => {
    await fc.assert(
      fc.property(
        fc.array(fileAt(tests)),
        fileAt(others),
        fc.array(fileAt(tests)),
        (before, other, after) => {
          expect(judge([...before, other, ...after], RUN_BY_NAME)).toEqual(NOT_ONLY_TESTS);
        },
      ),
    );
  });

  it("is never said to only add when any test that was there is gone", async () => {
    await fc.assert(
      fc.property(fc.array(fileAt(tests)), fileAt(tests), fc.array(fileAt(tests)), (before, gone, after) => {
        const files = [...before, { ...gone, change: "gone" as const }, ...after];
        expect(judge(files).kind).not.toBe("only_adds_to_tests");
      }),
    );
  });

  it("names every path of a mend that only adds", async () => {
    const plain = tests.map((path) => adding(path, "a"));
    await fc.assert(
      fc.property(fc.array(plain, { minLength: 1 }), (files) => {
        expect(judge(files)).toEqual(
          onlyAddsTo(...files.flatMap(({ file }) => (file.kind === "named" ? [file.path] : []))),
        );
      }),
    );
  });
});
