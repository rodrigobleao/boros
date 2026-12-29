import { describe, expect, it } from "vitest";
import { writeImportsOf } from "../../testing/trees-of-adapters.ts";
import {
  findingsOfTool,
  findingsOfTreeWithTools,
  REFUSED_AMONG_THE_TESTS_OF_A_TOOL,
  SMALLEST_TREE_OF_THE_THREE_TOOLS,
} from "../../testing/trees-of-tools.ts";

describe("the tests of tools/sweep", () => {
  it("are let through in tests inside the folder of what they test, wherever the sources are and whatever they import", () => {
    expect(
      findingsOfTool("tools/sweep", {
        "cli.ts": writeImportsOf(["./renames.ts", "./trees/tree.ts"]),
        "renames.ts": writeImportsOf(["./cli.ts"]),
        "trees/tree.ts": writeImportsOf(["../cli.ts"]),
        "trees/tests/tree.test.ts": "",
        "tests/cli.test.ts": writeImportsOf(["../cli.ts", "./answers.json"]),
        "tests/answers.json": "{}",
        "testing/fixture-repository.ts": "",
        "testing/fixture-repository.test.ts": "",
      }),
    ).toEqual([]);
  });

  it.each([
    ["beside its source", "count.test.ts", "tests"],
    ["beside its source in a folder", "trees/tree.test.ts", "trees/tests"],
    ["in a folder inside tests", "tests/deep/count.test.ts", "tests"],
  ])("are refused %s, with the folder to move them to", (_, name, folderToMoveItTo) => {
    expect(findingsOfTool("tools/sweep", { [name]: "" })).toEqual([
      {
        rule: "boros/tool-folder",
        where: `tools/sweep/src/${name}`,
        problem:
          "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
        fix: `Move it to tools/sweep/src/${folderToMoveItTo}.`,
      },
    ]);
  });

  it("have among them only the data that a test beside it names", () => {
    expect(findingsOfTool("tools/sweep", { "tests/bench.ts": "", "tests/unread.json": "{}" })).toEqual([
      { ...REFUSED_AMONG_THE_TESTS_OF_A_TOOL, where: "tools/sweep/src/tests/bench.ts" },
      { ...REFUSED_AMONG_THE_TESTS_OF_A_TOOL, where: "tools/sweep/src/tests/unread.json" },
    ]);
  });
});

describe("the check of the three tools", () => {
  it("does not read a file outside the source of the three", () => {
    expect(
      findingsOfTreeWithTools({
        ...SMALLEST_TREE_OF_THE_THREE_TOOLS,
        "tools/sweep/names/one.test.ts": "",
        "tools/mutation/bench.test.ts": "",
        "tools/an-old-tool/src/loose.test.ts": "",
        "vendor/tools/verify/src/loose.ts": "",
      }),
    ).toEqual([]);
  });

  it("is refused for each of the three that has no file to read, since it would have read nothing", () => {
    const refused = {
      rule: "boros/check-matched-nothing",
      problem: "The check boros/tool-folder found no file to read, so it would pass having read nothing.",
      fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
    };

    expect(findingsOfTreeWithTools({ "tools/mutation/README.md": "" })).toEqual([
      { ...refused, where: "tools/mutation/src/**" },
      { ...refused, where: "tools/verify/src/**" },
      { ...refused, where: "tools/sweep/src/**" },
    ]);
  });
});
