import { describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import { isSourcePath } from "../../repository-files.ts";
import { smallPackageTestFolderFindings } from "../small-package-test-folders.ts";

const SMALLEST_TREE_OF_JOBS_AND_API = { "packages/jobs/src/index.ts": "", "packages/api/src/index.ts": "" };

function findingsOfSmallPackages(textOfEachPath: Record<string, string>): Finding[] {
  const files = Object.entries({ ...SMALLEST_TREE_OF_JOBS_AND_API, ...textOfEachPath });
  return smallPackageTestFolderFindings(
    files.map(([path]) => path),
    files.filter(([path]) => isSourcePath(path)).map(([path, text]) => ({ path, text })),
  );
}

describe("the folders of the tests of a small package", () => {
  it("are let through when each test is in tests inside the folder of what it tests, beside the data it reads", () => {
    expect(
      findingsOfSmallPackages({
        "packages/jobs/src/exec-main.ts": "",
        "packages/jobs/src/tests/exec-main.test.ts": 'readFileSync("last-words.txt");\n',
        "packages/jobs/src/tests/last-words.txt": "",
        "packages/jobs/src/testing/bench.ts": "",
        "packages/jobs/src/testing/bench.test.ts": "",
        "packages/jobs/src/testing/silent.mjs": "",
        "packages/jobs/src/testing/tests/notes.md": "",
        "packages/jobs/src/tests-of-old.ts": "",
        "packages/api/src/reference/Card.json": "{}",
        "packages/api/src/reference/tests/cards.test.ts": "",
      }),
    ).toEqual([]);
  });

  it.each([
    ["beside its source", "stop.test.ts", "tests"],
    ["beside its source in a folder", "smoke/ports.test.ts", "smoke/tests"],
    ["in a folder inside tests", "tests/deep/stop.test.ts", "tests"],
    ["in a second tests inside tests", "tests/tests/stop.test.ts", "tests"],
    ["in a folder whose name only ends in tests", "old-tests/stop.test.ts", "old-tests/tests"],
    ["in a folder whose name only starts with tests", "tests-old/stop.test.ts", "tests-old/tests"],
    ["in a folder whose name only starts with testing", "testing-old/bench.test.ts", "testing-old/tests"],
    ["in a testing that is not the one of the package", "smoke/testing/bench.test.ts", "smoke/testing/tests"],
    ["in scenarios, which a small package does not have", "scenarios/night.test.ts", "scenarios/tests"],
  ])("refuse a test that is %s, with the folder to move it to", (_, name, folderToMoveItTo) => {
    expect(findingsOfSmallPackages({ [`packages/jobs/src/${name}`]: "" })).toEqual([
      {
        rule: "boros/small-package-test-folder",
        where: `packages/jobs/src/${name}`,
        problem:
          "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
        fix: `Move it to packages/jobs/src/${folderToMoveItTo}.`,
      },
    ]);
  });

  it("refuse what is neither a test nor data that a test beside it names", () => {
    const refused = {
      rule: "boros/small-package-test-folder",
      problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
      fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
    };

    expect(
      findingsOfSmallPackages({
        "packages/jobs/src/tests/stop.test.ts": 'import "./bench.ts";\nimport "./read.json";\n',
        "packages/jobs/src/tests/bench.ts": "",
        "packages/jobs/src/tests/read.json": "{}",
        "packages/jobs/src/tests/unread.json": "{}",
        "packages/jobs/src/tests/deep/state.ts": "",
        "packages/jobs/src/smoke/tests/ports.test.ts": 'import "../../tests/unread.json";\n',
      }),
    ).toEqual([
      { ...refused, where: "packages/jobs/src/tests/bench.ts" },
      { ...refused, where: "packages/jobs/src/tests/unread.json" },
      { ...refused, where: "packages/jobs/src/tests/deep/state.ts" },
    ]);
  });

  it("say nothing of how many source files there are, of their folders, nor of what they import", () => {
    const manySources = Array.from({ length: 50 }, (_, index) => [
      `packages/jobs/src/shared/file-${index}.ts`,
      'import "../pricing/price.ts";\n',
    ]);

    expect(
      findingsOfSmallPackages({
        ...Object.fromEntries(manySources),
        "packages/jobs/src/pricing/price.ts": 'import "../shared/file-0.ts";\n',
      }),
    ).toEqual([]);
  });
});

describe("the small packages", () => {
  const refusedToo = {
    rule: "boros/small-package-test-folder",
    problem: "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
  };

  it("are the jobs, the API and every adapter with no map, one that nobody named too", () => {
    expect(
      findingsOfSmallPackages({
        "packages/adapters/store-sqlite/src/rows.test.ts": "",
        "packages/adapters/an-adapter-nobody-named/package.json": "{}",
        "packages/adapters/an-adapter-nobody-named/src/index.ts": "",
        "packages/adapters/an-adapter-nobody-named/src/first.test.ts": "",
        "packages/jobs/src/stop.test.ts": "",
        "packages/api/src/feed.test.ts": "",
      }),
    ).toEqual([
      {
        ...refusedToo,
        where: "packages/jobs/src/stop.test.ts",
        fix: "Move it to packages/jobs/src/tests.",
      },
      {
        ...refusedToo,
        where: "packages/api/src/feed.test.ts",
        fix: "Move it to packages/api/src/tests.",
      },
      {
        ...refusedToo,
        where: "packages/adapters/store-sqlite/src/rows.test.ts",
        fix: "Move it to packages/adapters/store-sqlite/src/tests.",
      },
      {
        ...refusedToo,
        where: "packages/adapters/an-adapter-nobody-named/src/first.test.ts",
        fix: "Move it to packages/adapters/an-adapter-nobody-named/src/tests.",
      },
    ]);
  });

  it("are not the two adapters with a map, a file beside the adapters, nor a folder that only looks like theirs", () => {
    expect(
      findingsOfSmallPackages({
        "packages/adapters/workspace-git/src/seal/seal.test.ts": "",
        "packages/adapters/issues-github/src/checks/checks.test.ts": "",
        "packages/adapters/README.md": "",
        "packages/kernel/src/ids.test.ts": "",
        "packages/adapters-of-old/store/src/rows.test.ts": "",
        "vendor/packages/adapters/store-sqlite/src/rows.test.ts": "",
      }),
    ).toEqual([]);
  });

  it("are refused when one has no file in src, since the check would have read nothing", () => {
    const refusedForNoFile = {
      rule: "boros/check-matched-nothing",
      problem:
        "The check boros/small-package-test-folder found no file to read, so it would pass having read nothing.",
      fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
    };

    expect(
      smallPackageTestFolderFindings(["docs/notes.md", "packages/adapters/an-adapter/lib/first.test.ts"], []),
    ).toEqual([
      { ...refusedForNoFile, where: "packages/jobs/src/**" },
      { ...refusedForNoFile, where: "packages/api/src/**" },
      { ...refusedForNoFile, where: "packages/adapters/an-adapter/src/**" },
    ]);
  });
});
