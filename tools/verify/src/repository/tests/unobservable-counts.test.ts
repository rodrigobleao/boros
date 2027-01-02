import { describe, expect, it } from "vitest";
import {
  countUnobservableLinesByPackage,
  UNOBSERVABLE_LINES_ALLOWED,
  unobservableLineFindings,
} from "../unobservable-counts.ts";

function countsOf(files: readonly { path: string; text: string }[]): Record<string, Record<string, number>> {
  return Object.fromEntries(
    [...countUnobservableLinesByPackage(files)].map(([where, kinds]) => [where, Object.fromEntries(kinds)]),
  );
}

describe("the lines that say no test can see them go wrong", () => {
  it("are counted by package and by the kind that each names, one of five, or the lines kept for the types", () => {
    const text = [
      "// unobservable: quiet: the flag only silences what nobody reads",
      'run("--quiet");',
      "  // unobservable: encoding: the text is read the same either way",
      "  // unobservable: duration: a test would wait ten minutes",
      "// unobservable: order: it only decides which one is asked first",
      "// unobservable: fence: the first fence is tested where it stands",
      "// unobservable: fence: and so is this one",
      "// unobservable: types: only the types need it",
    ].join("\n");
    expect(
      countsOf([
        { path: "packages/adapters/one/src/a.ts", text },
        { path: "packages/adapters/one/src/deep/b.ts", text: "// unobservable: fence: one more" },
        { path: "tools/two/src/c.ts", text: "// unobservable: quiet: here too" },
        { path: "loose.ts", text: "// unobservable: order: outside any package" },
      ]),
    ).toEqual({
      "packages/adapters/one": { quiet: 1, encoding: 1, duration: 1, order: 1, fence: 3, types: 1 },
      "tools/two": { quiet: 1 },
      "loose.ts": { order: 1 },
    });
  });

  it("are no such line when the words are not a comment alone on its line", () => {
    const text = [
      'const said = "// unobservable: quiet: it only looks like one";',
      "run(); // unobservable: quiet: said after the code",
      "/* unobservable: quiet: another kind of comment */",
    ].join("\n");
    expect(countsOf([{ path: "packages/one/src/a.ts", text }])).toEqual({});
    expect(unobservableLineFindings([{ path: "packages/one/src/a.ts", text }], {})).toEqual([]);
  });

  it("are refused, each where it is, when they name no kind or one that is not on the list", () => {
    const text = [
      "// unobservable: the reason names no kind",
      "run();",
      "// unobservable: compiler: a kind that is not on the list",
      "// unobservable: Quiet: a kind is written in small letters",
      "// unobservable: quiet:the reason starts right after the kind",
      "// unobservable: a reason that only mentions fence: on its way",
      "// unobservable: quiet: this one says its kind",
    ].join("\n");
    const findings = unobservableLineFindings([{ path: "packages/one/src/a.ts", text }], {
      "packages/one": { quiet: 1 },
    });
    expect(findings.map(({ rule, where }) => `${rule} ${where}`)).toEqual([
      "boros/unobservable-kind packages/one/src/a.ts:1",
      "boros/unobservable-kind packages/one/src/a.ts:3",
      "boros/unobservable-kind packages/one/src/a.ts:4",
      "boros/unobservable-kind packages/one/src/a.ts:5",
      "boros/unobservable-kind packages/one/src/a.ts:6",
    ]);
    expect(findings[0]).toEqual({
      rule: "boros/unobservable-kind",
      where: "packages/one/src/a.ts:1",
      problem:
        "This line says that no test can see the line below it go wrong, and does not say which kind of line that is.",
      fix: "Say which kind of line this is, as `// unobservable: <kind>: <reason>`: quiet, encoding, duration, order, fence. A line that is there for the compiler is none of them: make the type say what is true and delete the line.",
    });
  });

  it("are refused for a package and a kind with more of them than the number written down, and not up to it", () => {
    const files = [
      { path: "packages/one/src/a.ts", text: "// unobservable: fence: one\n// unobservable: fence: two" },
      { path: "packages/one/src/b.ts", text: "// unobservable: types: three" },
      { path: "packages/two/src/c.ts", text: "// unobservable: order: four" },
    ];
    const allowed = { "packages/one": { fence: 1, types: 1 }, "packages/two": { order: 1 } };
    expect(unobservableLineFindings(files, allowed)).toEqual([
      {
        rule: "boros/unobservable-count",
        where: "packages/one",
        problem:
          "Lines of the kind fence that say no test can see them go wrong: 2 here, and at most 1 may be.",
        fix: "Write the test that sees the line go wrong, or make the code simpler so that the line goes. The numbers allowed are in tools/verify/src/repository/unobservable-counts.ts, they only go down, and the one of the kind types never goes up.",
      },
    ]);
    expect(
      unobservableLineFindings(files, { "packages/one": { fence: 2, types: 1 } }).map(
        ({ where, problem }) => `${where} ${problem}`,
      ),
    ).toEqual([
      "packages/two Lines of the kind order that say no test can see them go wrong: 1 here, and at most 0 may be.",
    ]);
    expect(unobservableLineFindings(files, { ...allowed, "packages/one": { fence: 3, types: 1 } })).toEqual(
      [],
    );
  });

  it("are allowed as many as this repository holds today, and no more", () => {
    const total = Object.values(UNOBSERVABLE_LINES_ALLOWED)
      .flatMap((kinds) => Object.values(kinds))
      .reduce((sum, count) => sum + count, 0);
    expect(total).toBe(59);
    expect(UNOBSERVABLE_LINES_ALLOWED["packages/kernel"]).toBeUndefined();
  });
});
